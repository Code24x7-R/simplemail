import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PstService } from '@main/pst/pst-service'
import { FakePstReader, type FakePstOptions } from '@main/pst/fake-reader'
import { openDatabase } from '@main/db/database'
import { Repository } from '@main/db/repository'
import { mainSanitizer } from '@main/html/sanitizer'
import { fixedClock } from '@shared/runtime'
import type { PstItemSummary, PstReader } from '@shared/types'
import { PstParserUnavailableError } from '@shared/pst/errors'

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

interface Harness {
  service: PstService
  repo: Repository
  dir: string
  events: Array<{ channel: string; payload: any }>
  close: () => void
}

function harness(
  options: FakePstOptions = {},
  archivesDir?: string,
  shared?: { repo: Repository; dir: string },
  readerFactory?: (path: string) => Promise<PstReader>
): Harness {
  const dir = archivesDir ?? shared?.dir ?? mkdtempSync(join(tmpdir(), 'simplemail-pst-'))
  const db = shared ? null : openDatabase(':memory:', { memory: true })
  const repo = shared?.repo ?? new Repository(db!)
  const events: Array<{ channel: string; payload: any }> = []
  const service = new PstService({
    repo,
    archivesDir: dir,
    clock: fixedClock(Date.UTC(2024, 0, 1)),
    logger,
    emit: (channel, payload) => events.push({ channel, payload }),
    createReader:
      readerFactory ??
      (async (path: string): Promise<PstReader> => {
        if (path.includes('corrupt')) throw new Error('truncated file')
        return new FakePstReader(options)
      }),
    createArchivePath: (archiveId) => join(dir, `${archiveId}.db`),
    pickFile: async () => null,
    sanitizer: mainSanitizer
  })
  return { service, repo, dir, events, close: () => db?.close() }
}

function pstFile(dir: string, name: string): string {
  const path = join(dir, name)
  writeFileSync(path, Buffer.concat([Buffer.from('!BDN', 'ascii'), Buffer.alloc(512)]))
  return path
}

async function waitFor(check: () => boolean, timeout = 20_000): Promise<void> {
  const start = Date.now()
  return new Promise<void>((resolve, reject) => {
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer)
        resolve()
      } else if (Date.now() - start > timeout) {
        clearInterval(timer)
        reject(new Error('timed out waiting for condition'))
      }
    }, 25)
  })
}

let current: Harness | null = null
afterEach(async () => {
  await current?.service.close()
  current?.close()
  current = null
})

describe('PST scanning and attach', () => {
  it('scans a PST and reports mail vs skipped classes', async () => {
    current = harness({ total: 60 })
    const scan = await current.service.scan(pstFile(current.dir, 'legacy.pst'))
    expect(scan.totalMessages).toBe(60)
    expect(scan.mailMessages).toBeLessThan(60)
    expect(scan.skippedClasses['IPM.Appointment']).toBeGreaterThan(0)
    expect(scan.folders.length).toBeGreaterThan(1)
    expect(scan.estimatedSeconds).toBeGreaterThan(0)
  })

  it('rejects OST files with an actionable explanation', async () => {
    current = harness()
    await expect(current.service.scan('mailbox.ost')).rejects.toThrow(/OST files are tied to an Exchange profile/)
  })

  it('rejects a non-PST file before parsing', async () => {
    current = harness()
    await expect(current.service.scan('notes.txt')).rejects.toThrow(/\.pst/)
  })

  it('rejects a .pst file whose magic header is missing', async () => {
    current = harness()
    const path = join(current.dir, 'fake.pst')
    writeFileSync(path, Buffer.from('this is not a pst file'))
    await expect(current.service.scan(path)).rejects.toThrow(/not a valid Outlook PST/)
  })

  it('attaches a file read-only and browses it in place', async () => {
    current = harness({ total: 30 })
    const attached = await current.service.attach(pstFile(current.dir, 'legacy.pst'))
    expect(attached.archive.mode).toBe('attach')
    const folders = await current.service.archiveFolders(attached.archive.id)
    expect(folders.length).toBeGreaterThan(1)
    const messages = await current.service.archiveMessages(attached.archive.id, folders[0].path, 0, 10)
    expect(messages.length).toBeGreaterThan(0)
    const detail = await current.service.archiveMessage(attached.archive.id, messages[0].uid)
    expect(detail.html ?? detail.text).toBeTruthy()
    expect(detail.html ?? '').not.toContain('<script')
  })

  it('marks a missing linked file as unavailable and relocates it', async () => {
    const { service, dir } = (current = harness({ total: 30 }))
    const original = pstFile(dir, 'legacy.pst')
    const attached = await service.attach(original)
    expect(service.listArchives()[0].available).toBe(true)

    unlinkSync(original)
    // Simulate an app restart: the in-memory reader is gone, so availability
    // must be derived from the file on disk.
    await service.close()
    expect(service.listArchives()[0].available).toBe(false)

    const moved = pstFile(dir, 'moved.pst')
    const result = await service.relocate(attached.archive.id, moved)
    expect(result.cancelled).toBe(false)
    expect(result.archive.sourcePath).toBe(moved)
    expect(result.archive.available).toBe(true)
    const folders = await service.archiveFolders(attached.archive.id)
    expect(folders.length).toBeGreaterThan(1)
  })
})

describe('PST import', () => {
  it('imports mail, sanitizes hostile HTML, stores attachments and survives cache clearing', async () => {
    current = harness({ total: 60 })
    const { service, events, repo } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'legacy.pst'))
    await waitFor(() => events.some((e) => e.channel === 'pst:done' && e.payload.archiveId === archiveId))
    const done = events.find((e) => e.channel === 'pst:done')!
    expect(done.payload.progress.messagesImported).toBeGreaterThan(0)
    expect(done.payload.progress.failed).toBe(0)
    // The sidebar must learn about the archive without a restart.
    expect(events.filter((e) => e.channel === 'archives:changed').length).toBeGreaterThanOrEqual(2)
    expect(events.some((e) => e.channel === 'archives:changed' && e.payload.archiveId === archiveId)).toBe(true)

    const archives = service.listArchives()
    expect(archives[0]).toMatchObject({ id: archiveId, mode: 'import', complete: true })

    const folders = await service.archiveFolders(archiveId)
    expect(folders.length).toBeGreaterThan(1)
    const messages = await service.archiveMessages(archiveId, folders[0].path, 0, 50)
    expect(messages.length).toBeGreaterThan(0)
    const unread = await service.archiveMessages(archiveId, folders[0].path, 0, 500, {
      unreadOnly: true
    })
    expect(unread.length).toBeGreaterThan(0)
    expect(unread.every((message) => !message.flags.seen)).toBe(true)
    expect(await service.archiveCount(archiveId, folders[0].path, { unreadOnly: true })).toBe(
      unread.length
    )
    const newest = await service.archiveMessages(archiveId, folders[0].path, 0, 500, {
      sort: 'newest'
    })
    const oldest = await service.archiveMessages(archiveId, folders[0].path, 0, 500, {
      sort: 'oldest'
    })
    expect(oldest[0].uid).toBe(newest[newest.length - 1].uid)
    // The message list must carry the archive ID (not the archive DB path) so
    // opening a message can resolve the archive again.
    expect(messages[0].archiveId).toBe(archiveId)
    const detail = await service.archiveMessage(archiveId, messages[0].uid)
    expect(detail.html ?? '').not.toMatch(/<script/i)
    expect(detail.html ?? '').not.toMatch(/onerror/i)
    expect(detail.html ?? '').not.toMatch(/javascript:/i)

    // Find a message with an attachment and read the stored blob.
    let attachmentMessage: { uid: number; folderPath: string } | null = null
    for (const folder of folders) {
      const list = await service.archiveMessages(archiveId, folder.path, 0, 500)
      const hit = list.find((m) => m.hasAttachments)
      if (hit) {
        attachmentMessage = { uid: hit.uid, folderPath: folder.path }
        break
      }
    }
    expect(attachmentMessage).toBeTruthy()
    const withAttachment = await service.archiveMessage(archiveId, attachmentMessage!.uid, attachmentMessage!.folderPath)
    expect(withAttachment.attachments.length).toBeGreaterThan(0)
    const blob = await service.archiveAttachment(archiveId, attachmentMessage!.uid, withAttachment.attachments[0].id)
    expect(blob.content.length).toBeGreaterThan(0)

    // "Clear local cache" must not touch imported archives.
    repo.clearCache()
    expect((await service.archiveMessages(archiveId, folders[0].path, 0, 10)).length).toBeGreaterThan(0)
  })

  it('imports only the folder subset chosen in the import dialog', async () => {
    current = harness({ total: 60 })
    const { service, events } = current
    const scan = await service.scan(pstFile(current.dir, 'subset.pst'))
    const chosen = scan.folders.find((folder) => folder.mailCount > 0)!.path
    const { archiveId } = await service.import(pstFile(current.dir, 'subset.pst'), [chosen])
    await waitFor(() => events.some((e) => e.channel === 'pst:done' && e.payload.archiveId === archiveId))
    const folders = await service.archiveFolders(archiveId)
    expect(folders.map((folder) => folder.path)).toEqual([chosen])
    expect((await service.archiveMessages(archiveId, chosen, 0, 500)).length).toBeGreaterThan(0)
  })

  it('stops an import when the parser worker fails and leaves it resumable', async () => {
    class FailingReader extends FakePstReader {
      private pages = 0
      override async listMessages(folderPath: string, offset: number, limit: number): Promise<PstItemSummary[]> {
        this.pages += 1
        if (this.pages > 1) {
          throw new PstParserUnavailableError('The PST parser exceeded its memory limit.', 'memory')
        }
        return super.listMessages(folderPath, offset, limit)
      }
    }
    current = harness({ total: 80 }, undefined, undefined, async () => new FailingReader())
    const { service, events } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'hostile.pst'))
    await waitFor(() => events.some((e) => e.channel === 'pst:error' && e.payload.archiveId === archiveId))
    const error = events.find((e) => e.channel === 'pst:error')!
    expect(error.payload.message).toContain('memory limit')
    const archive = service.listArchives().find((row) => row.id === archiveId)
    expect(archive?.complete).toBe(false)
    expect(events.some((e) => e.channel === 'pst:done' && e.payload.archiveId === archiveId)).toBe(false)
  })

  it('supports multiple imported archives and resolves messages per archive', async () => {
    current = harness({ total: 24 })
    const { service, events } = current
    const first = await service.import(pstFile(current.dir, 'first.pst'))
    await waitFor(() => events.some((e) => e.channel === 'pst:done' && e.payload.archiveId === first.archiveId))
    const second = await service.import(pstFile(current.dir, 'second.pst'))
    await waitFor(() => events.some((e) => e.channel === 'pst:done' && e.payload.archiveId === second.archiveId))
    expect(service.listArchives()).toHaveLength(2)
    expect(first.archiveId).not.toBe(second.archiveId)

    for (const archiveId of [first.archiveId, second.archiveId]) {
      const folders = await service.archiveFolders(archiveId)
      const list = await service.archiveMessages(archiveId, folders[0].path, 0, 20)
      expect(list.length).toBeGreaterThan(0)
      for (const message of list) expect(message.archiveId).toBe(archiveId)
      const detail = await service.archiveMessage(archiveId, list[0].uid, list[0].folderPath)
      expect(detail.archiveId).toBe(archiveId)
      expect(detail.html ?? detail.text).toBeTruthy()
    }

    const firstHits = service.searchArchive(first.archiveId, '"legacy"', 50)
    expect(firstHits.length).toBeGreaterThan(0)
    expect(firstHits.every((m) => m.archiveId === first.archiveId)).toBe(true)
    const secondHits = service.searchArchive(second.archiveId, '"legacy"', 50)
    expect(secondHits.length).toBeGreaterThan(0)
    expect(secondHits.every((m) => m.archiveId === second.archiveId)).toBe(true)
    expect(service.searchArchives('"legacy"', 500).length).toBeGreaterThanOrEqual(firstHits.length + secondHits.length)

    await service.remove(first.archiveId, true)
    expect(service.listArchives().map((a) => a.id)).toEqual([second.archiveId])
  })

  it('cancels, then resumes without duplicates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'simplemail-pst-resume-'))
    current = harness({ total: 120, messageDelayMs: 6 }, dir)
    const { service, events } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'legacy.pst'))
    await waitFor(() =>
      events.some(
        (e) => e.channel === 'pst:progress' && e.payload.archiveId === archiveId && e.payload.progress.messagesImported >= 3
      )
    )
    await service.cancel(archiveId)
    await waitFor(() => events.some((e) => e.channel === 'pst:cancelled'))
    const cancelled = events.find((e) => e.channel === 'pst:cancelled')!
    const importedBefore = cancelled.payload.progress.messagesImported
    expect(importedBefore).toBeGreaterThan(0)
    expect(importedBefore).toBeLessThan(120)

    // A new service over the same database resumes from the persisted cursors.
    await service.close()
    const resumed = harness({ total: 120 }, dir, { repo: current.repo, dir })
    current = resumed
    const again = await resumed.service.import(pstFile(dir, 'legacy.pst'))
    expect(again.archiveId).toBe(archiveId)
    expect(again.resume).toBe(true)
    await waitFor(() => resumed.events.some((e) => e.channel === 'pst:done'))
    const folders = await resumed.service.archiveFolders(archiveId)
    const total = await resumed.service.archiveCount(archiveId, folders[0].path)
    expect(total).toBeGreaterThan(0)
    const all = await resumed.service.archiveMessages(archiveId, folders[0].path, 0, 1000)
    const unique = new Set(all.map((m) => m.messageId))
    expect(unique.size).toBe(all.length)
  })

  it('closes the active reader when cancellation interrupts a pending message', async () => {
    const base = new FakePstReader({ total: 1 })
    let messageStarted = false
    let closeCalled = false
    let rejectMessage: ((err: Error) => void) | undefined
    const reader: PstReader = {
      open: (path) => base.open(path),
      folders: () => base.folders(),
      listMessages: (folder, offset, limit) => base.listMessages(folder, offset, limit),
      message: async () => {
        messageStarted = true
        return new Promise((_, reject) => {
          rejectMessage = reject
        })
      },
      close: async () => {
        closeCalled = true
        rejectMessage?.(new Error('reader closed'))
        await base.close()
      }
    }
    current = harness({}, undefined, undefined, async () => reader)
    const { service } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'blocked.pst'))
    await waitFor(() => messageStarted)
    await service.cancel(archiveId)
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:cancelled'))
    expect(closeCalled).toBe(true)
    expect(current.events.some((e) => e.channel === 'pst:error')).toBe(false)
  })

  it('removes an archive and its files only after explicit confirmation', async () => {
    current = harness({ total: 12 })
    const { service, repo, dir } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'legacy.pst'))
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:done'))
    await expect(service.remove(archiveId, false)).rejects.toThrow(/confirmation/)
    expect(repo.listArchives()).toHaveLength(1)
    await service.close()
    writeFileSync(join(dir, `${archiveId}.db-wal`), 'wal')
    writeFileSync(join(dir, `${archiveId}.db-shm`), 'shm')
    mkdirSync(join(dir, archiveId, 'blobs'), { recursive: true })
    writeFileSync(join(dir, archiveId, 'blobs', 'blob'), 'content')
    await service.remove(archiveId, true)
    expect(repo.listArchives()).toHaveLength(0)
    expect(existsSync(join(dir, `${archiveId}.db`))).toBe(false)
    expect(existsSync(join(dir, `${archiveId}.db-wal`))).toBe(false)
    expect(existsSync(join(dir, `${archiveId}.db-shm`))).toBe(false)
    expect(existsSync(join(dir, archiveId))).toBe(false)
  })

  it('warns instead of silently leaving stale archive files', async () => {
    current = harness({ total: 6 })
    const { service, dir } = current
    const { archiveId } = await service.import(pstFile(current.dir, 'legacy.pst'))
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:done'))
    await service.close()
    await service.remove(archiveId, true)
    logger.warn.mockClear()

    const staleWal = join(dir, `${archiveId}.db-wal`)
    mkdirSync(staleWal)
    try {
      await service.remove(archiveId, true)
      expect(logger.warn).toHaveBeenCalledWith(
        'archive cleanup failed',
        expect.objectContaining({ archiveId, path: staleWal })
      )
    } finally {
      rmSync(staleWal, { recursive: true, force: true })
    }
  })

  it('surfaces a corrupt file as an actionable error instead of crashing', async () => {
    current = harness()
    await expect(current.service.scan(pstFile(current.dir, 'corrupt.pst'))).rejects.toThrow(/damaged/)
  })

  it('explains a broken B-tree index instead of exposing the raw library error', async () => {
    current = harness({ total: 10, openError: 'PSTFile :: findBtreeItem Unable to find 8750 is desc: true' })
    const file = pstFile(current.dir, 'broken-index.pst')
    await expect(current.service.scan(file)).rejects.toThrow(/inconsistent internal index/)
    await expect(current.service.scan(file)).rejects.toThrow(/ScanPST/)
  })

  it('reports a broken index during import and still closes cleanly', async () => {
    current = harness({ total: 10, openError: 'PSTFile :: findBtreeItem Unable to find 8750 is desc: true' })
    const { archiveId } = await current.service.import(pstFile(current.dir, 'broken-index.pst'))
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:error'))
    const error = current.events.find((e) => e.channel === 'pst:error')!
    expect(error.payload.archiveId).toBe(archiveId)
    expect(error.payload.message).toMatch(/inconsistent internal index/)
    expect(error.payload.message).not.toContain('findBtreeItem')
  })

  it('shows non-fatal read warnings during scan and import', async () => {
    const warning = 'Inbox: reading stopped after 2 item(s) (PSTFile :: findBtreeItem Unable to find 8750 is desc: true)'
    const factory = async (): Promise<PstReader> => {
      const base = new FakePstReader({ total: 9 })
      return {
        open: async (path: string) => ({ ...(await base.open(path)), warnings: [warning] }),
        folders: () => base.folders(),
        listMessages: (folder, offset, limit) => base.listMessages(folder, offset, limit),
        message: (uid) => base.message(uid),
        close: () => base.close()
      }
    }
    current = harness({}, undefined, undefined, factory)
    const file = pstFile(current.dir, 'partial.pst')
    const scan = await current.service.scan(file)
    expect(scan.warnings?.[0]).toContain('reading stopped after 2 item(s)')
    const { archiveId } = await current.service.import(file)
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:warning'))
    const event = current.events.find((e) => e.channel === 'pst:warning')!
    expect(event.payload.archiveId).toBe(archiveId)
    expect(event.payload.message).toMatch(/could not be read/)
    await waitFor(() => current!.events.some((e) => e.channel === 'pst:done'))
  })
})
