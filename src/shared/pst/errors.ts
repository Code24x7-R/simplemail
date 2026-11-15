/**
 * Fatal parser-process failures. Unlike a damaged item/folder, these mean the
 * isolated worker can no longer produce trustworthy results (PST-05/SEC-09).
 * Import must stop and keep the archive resumable rather than marking it done.
 */
export type PstParserFailureKind = 'timeout' | 'memory' | 'heartbeat' | 'crash'

export class PstParserUnavailableError extends Error {
  readonly kind: PstParserFailureKind

  constructor(message: string, kind: PstParserFailureKind = 'crash') {
    super(message)
    this.name = 'PstParserUnavailableError'
    this.kind = kind
  }
}
