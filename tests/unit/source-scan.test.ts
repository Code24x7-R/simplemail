import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) walk(path, files)
    else if (/\.(ts|tsx)$/.test(path)) files.push(path)
  }
  return files
}

const sourceFiles = walk('src')

describe('architecture and single-injection invariants', () => {
  it('shared/ contains no electron, fs or window usage (ARCH-01)', () => {
    for (const file of sourceFiles.filter((f) => f.includes(`src${join('shared', '')}`) || f.includes('/shared/') || f.includes('\\shared\\'))) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/from ['"]electron['"]/)
      expect(source, file).not.toMatch(/from ['"](node:)?fs(\/promises)?['"]/)
      expect(source, file).not.toMatch(/\bwindow\./)
    }
  })

  it('has no dangerouslySetInnerHTML anywhere in src', () => {
    const hits = sourceFiles.filter((file) => readFileSync(file, 'utf8').includes('dangerouslySetInnerHTML'))
    expect(hits).toEqual([])
  })

  it('injects message HTML through exactly one srcdoc sink (HTML-04)', () => {
    const hits = sourceFiles.filter((file) => /srcDoc\s*=/.test(readFileSync(file, 'utf8')))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain('SafeMessageHtml')
  })

  it('keeps DOMPurify behind the shared adapter', () => {
    const hits = sourceFiles.filter((file) => readFileSync(file, 'utf8').includes(`from 'dompurify'`))
    expect(hits).toEqual([join('src', 'shared', 'html', 'purify-adapter.ts')])
  })

  it('contains no third-party placeholder hosts in production code', () => {
    for (const file of sourceFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/placehold(er)?\.(com|co|it|net)/i)
      expect(source, file).not.toMatch(/via\.placeholder/i)
    }
  })

  it('keeps the viewer CSP free of remote hosts', () => {
    const policy = readFileSync(join('src', 'shared', 'html', 'policy.ts'), 'utf8')
    const line = policy.replace(/\s+/g, ' ')
    expect(line).toContain("default-src 'none'")
    expect(line).toContain('simplemail-img:')
    expect(line).not.toMatch(/https?:\/\//)
  })

  it('keeps runtime dependencies disjoint from devDependencies (packaging guard)', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
    }
    const overlap = Object.keys(pkg.dependencies).filter((dep) => dep in pkg.devDependencies)
    expect(overlap).toEqual([])
    for (const required of [
      'better-sqlite3',
      'jsdom',
      'imapflow',
      'mailparser',
      'nodemailer',
      'smtp-server',
      'dompurify',
      'cheerio',
      'openid-client',
      'pst-extractor',
      'zod'
    ]) {
      expect(pkg.dependencies[required], required).toBeTruthy()
    }
  })
})
