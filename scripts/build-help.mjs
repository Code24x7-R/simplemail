/**
 * Generates the in-app Help window from manual.md.
 *
 * manual.md is the single source for the user guide. Running this before a build
 * keeps the packaged Help content in sync instead of maintaining a second copy.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marked, Renderer } from 'marked'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const markdown = await readFile(join(root, 'manual.md'), 'utf8')

function escapeHtml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function plainText(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function slug(value) {
  return plainText(value)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

const renderer = new Renderer()
renderer.heading = function heading({ tokens, depth }) {
  const text = this.parser.parseInline(tokens)
  return `<h${depth} id="${slug(text)}">${text}</h${depth}>\n`
}
renderer.link = function link({ href, title, tokens }) {
  const text = this.parser.parseInline(tokens)
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
  if (href.startsWith('#')) {
    return `<a href="${escapeHtml(href)}"${titleAttr}>${text}</a>`
  }
  if (/^(https?:|mailto:)/i.test(href)) {
    return `<a href="${escapeHtml(href)}"${titleAttr} target="_blank" rel="noreferrer">${text}</a>`
  }
  // Relative repository links are not available inside the packaged app.
  return `<span${titleAttr}>${text}</span>`
}

const body = marked.parse(markdown, { gfm: true, async: false, renderer })
const sections = [...markdown.matchAll(/^##\s+(.+?)\s*$/gm)].map((match) => ({
  id: slug(match[1]),
  text: plainText(match[1]).replace(/[*_`]/g, '')
})).filter((section) => section.id !== 'contents')
const contents = sections
  .map((section) => `<a href="#${section.id}">${escapeHtml(section.text)}</a>`)
  .join('\n')

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<title>SimpleMail Help</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7f8;
    --panel: #ffffff;
    --text: #1f2933;
    --muted: #5f6b76;
    --border: #d9dde2;
    --accent: #1d4ed8;
    --code: #f0f2f5;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f172a;
      --panel: #111827;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --border: #374151;
      --accent: #93c5fd;
      --code: #1f2937;
    }
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 14px/1.55 "Segoe UI", system-ui, sans-serif;
  }
  .layout {
    display: grid;
    grid-template-columns: 250px minmax(0, 1fr);
    min-height: 100vh;
  }
  nav {
    position: sticky;
    top: 0;
    height: 100vh;
    overflow: auto;
    padding: 18px 14px;
    background: var(--panel);
    border-right: 1px solid var(--border);
  }
  nav .brand { font-size: 15px; font-weight: 700; margin-bottom: 2px; }
  nav .hint { font-size: 11px; color: var(--muted); margin-bottom: 14px; }
  nav a {
    display: block;
    padding: 4px 8px;
    border-radius: 5px;
    color: var(--text);
    text-decoration: none;
    font-size: 12.5px;
  }
  nav a:hover { background: var(--code); color: var(--accent); }
  main {
    width: min(900px, 100%);
    padding: 24px 32px 64px;
  }
  h1, h2, h3, h4 { line-height: 1.25; scroll-margin-top: 16px; }
  h1 { font-size: 26px; margin: 0 0 12px; }
  h2 { font-size: 20px; margin: 30px 0 8px; padding-top: 6px; border-top: 1px solid var(--border); }
  h3 { font-size: 15.5px; margin: 20px 0 6px; }
  p { margin: 8px 0; }
  ul, ol { margin: 8px 0; padding-left: 24px; }
  li { margin: 3px 0; }
  a { color: var(--accent); }
  code {
    font: 12.5px Consolas, "Cascadia Mono", monospace;
    background: var(--code);
    padding: 1px 4px;
    border-radius: 3px;
  }
  pre {
    background: var(--code);
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 10px 12px;
    overflow: auto;
  }
  pre code { background: transparent; padding: 0; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { border: 1px solid var(--border); padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background: var(--code); }
  blockquote {
    margin: 12px 0;
    padding: 4px 0 4px 12px;
    border-left: 3px solid var(--border);
    color: var(--muted);
  }
  hr { border: 0; border-top: 1px solid var(--border); margin: 24px 0; }
  @media (max-width: 720px) {
    .layout { grid-template-columns: 1fr; }
    nav { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--border); }
    main { padding: 18px; }
  }
</style>
</head>
<body>
<div class="layout">
  <nav aria-label="Help contents">
    <div class="brand">SimpleMail Help</div>
    <div class="hint">Press F1 or use Help → SimpleMail Help</div>
    ${contents}
  </nav>
  <main>
${body}
  </main>
</div>
</body>
</html>
`

await mkdir(join(root, 'out', 'help'), { recursive: true })
await writeFile(join(root, 'out', 'help', 'index.html'), html, 'utf8')
console.log('Help generated from manual.md -> out/help/index.html')
