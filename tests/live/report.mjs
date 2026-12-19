import { Ledger } from './ledger.mjs'
import { checkDirectory, ledgerPath } from './paths.mjs'

export const yuan = units => (units / 1e8).toFixed(8)

export function balance(path) {
  const ledger = new Ledger(path)
  try {
    const { spent, pending, available } = ledger.balance()
    console.log({ spentUpperCny: yuan(spent), pendingCny: yuan(pending), availableCny: yuan(available) })
    return available
  } finally { ledger.close() }
}

// A missing, invalid or unsafe ledger must never expose paths or turn
// an explicit live-test block into an uncaught exception.
export function reportLiveBalance() {
  try {
    checkDirectory()
    balance(ledgerPath)
  } catch {
    console.error('BLOCKED Shared budget unavailable')
    process.exitCode = 2
  }
}
