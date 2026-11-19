import { VIEWER_CSP } from './policy'

export interface ViewerDocumentOptions {
  dark?: boolean
  allowRemoteImages?: boolean
}

/** Wraps sanitized markup in the sandboxed viewer document with a CSP (HTML-06). */
export function buildViewerDocument(bodyHtml: string, options: ViewerDocumentOptions = {}): string {
  void options
  // Message content keeps a light canvas so colours and contrast stay faithful
  // in both app themes; the surrounding chrome still follows the theme.
  const bg = '#ffffff'
  const fg = '#1a1c1f'
  const link = '#0b57d0'
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${VIEWER_CSP}">
<meta name="referrer" content="no-referrer">
<style>
html,body{margin:0;padding:0;background:${bg};color:${fg};}
body{font-family:"Segoe UI",system-ui,sans-serif;font-size:14px;line-height:1.45;padding:12px;overflow-wrap:break-word;word-break:break-word;}
img{max-width:100%;height:auto;}
a{color:${link};}
blockquote{border-left:3px solid ${options.dark ? '#3a3f46' : '#d9dde2'};margin:8px 0;padding:2px 0 2px 12px;color:${options.dark ? '#b6bcc4' : '#4a5057'};}
pre{white-space:pre-wrap;font-family:Consolas,monospace;font-size:12.5px;}
table{border-collapse:collapse;max-width:100%;}
img[data-blocked-image]{display:none;}
</style></head><body>${bodyHtml}</body></html>`
}
