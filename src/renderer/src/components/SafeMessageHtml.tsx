import { useMemo } from 'react'
import { buildViewerDocument } from '@shared/html/sanitize'

/**
 * The single HTML injection point (HTML-04). Message markup is placed into a
 * sandboxed iframe via srcdoc; scripts and same-origin access are both denied,
 * and the document carries its own strict CSP.
 */
export function SafeMessageHtml({ html, dark }: { html?: string; dark: boolean }) {
  const document = useMemo(() => buildViewerDocument(html ?? '', { dark }), [html, dark])
  return (
    <iframe
      title="Message content"
      sandbox="allow-popups"
      referrerPolicy="no-referrer"
      srcDoc={document}
      className="h-full w-full border-0 bg-white"
    />
  )
}
