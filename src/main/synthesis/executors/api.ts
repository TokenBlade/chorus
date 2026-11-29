/**
 * Optional API executor (design §9.4, Phase 5). Deliberately not implemented in
 * the MVP: it would require key storage in the OS keychain and per-provider API
 * clients. The settings surface can select it and receives a clear error.
 */
export async function runApiExecutor(): Promise<string> {
  throw new Error('NOT_IMPLEMENTED')
}
