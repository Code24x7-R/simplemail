import type { Session } from 'electron'
import { session } from 'electron'
import type { Logger } from '@shared/types'

export interface SecurityState {
  blockedRequests: string[]
}

/**
 * Renderer hardening (SEC-01..SEC-04, HTML-07).
 * CSP is set on document responses; permission handlers deny everything;
 * image loads to arbitrary hosts are blocked (the viewer may only use
 * data: and the app's own simplemail-img: protocol).
 */
export function configureSessionSecurity(
  target: Session,
  logger: Logger,
  allowedDevOrigin?: string
): SecurityState {
  const state: SecurityState = { blockedRequests: [] }

  target.webRequest.onHeadersReceived((details, callback) => {
    const devConnect = allowedDevOrigin
      ? ` ws://localhost:* http://localhost:* ws://127.0.0.1:* http://127.0.0.1:*`
      : ''
    const csp = [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: simplemail-img:",
      "font-src 'self' data:",
      `connect-src 'self'${devConnect}`,
      "media-src 'none'",
      "object-src 'none'",
      "frame-src 'self' data:",
      "base-uri 'none'",
      "form-action 'none'"
    ].join('; ')
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
        'X-Content-Type-Options': ['nosniff'],
        'Referrer-Policy': ['no-referrer']
      }
    })
  })

  target.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url
    if (url.startsWith('devtools:') || url.startsWith('chrome-extension://') || url.startsWith('file://')) {
      return callback({})
    }
    if (allowedDevOrigin && url.startsWith(allowedDevOrigin)) return callback({})
    if (url.startsWith('http://localhost') || url.startsWith('ws://localhost') || url.startsWith('http://127.0.0.1') || url.startsWith('ws://127.0.0.1')) {
      return callback({})
    }
    // Message images may only come from the app protocol or inline data.
    if (details.resourceType === 'image' && !url.startsWith('simplemail-img:') && !url.startsWith('data:')) {
      if (state.blockedRequests.length < 200) state.blockedRequests.push(url)
      logger.warn('blocked external image request', { host: safeHost(url) })
      return callback({ cancel: true })
    }
    return callback({})
  })

  // Copy buttons use navigator.clipboard.writeText. Clipboard writes are
  // harmless and renderer-only; every other permission remains denied.
  const allowedPermissions = new Set(['clipboard-sanitized-write'])
  target.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = allowedPermissions.has(permission)
    if (!allowed) logger.warn('permission request denied', { permission })
    callback(allowed)
  })
  target.setPermissionCheckHandler((_wc, permission) => allowedPermissions.has(permission))
  return state
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'invalid'
  }
}

export function configureDefaultSession(logger: Logger, allowedDevOrigin?: string): {
  state: SecurityState
  viewerSession: Session
} {
  const state = configureSessionSecurity(session.defaultSession, logger, allowedDevOrigin)
  // A dedicated in-memory partition for any isolated viewer content.
  const viewerSession = session.fromPartition('simplemail-viewer', { cache: false })
  configureSessionSecurity(viewerSession, logger)
  viewerSession.clearStorageData().catch(() => {})
  return { state, viewerSession }
}
