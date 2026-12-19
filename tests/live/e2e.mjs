import { existsSync } from 'node:fs'
import { ledgerPath } from './paths.mjs'
import { Ledger } from './ledger.mjs'

// This branch has no approved site registrations. Never substitute the
// loopback fixtures or the one-question driver smoke for a real journey.
const prerequisites = [
  ['Plugin archive', existsSync('dist/dsh-plugin-chorus-2.0.0-dev.tgz')],
  ['Two approved and tested websites', false],
  ['On-site comparison', false]
]
for (const [label, ok] of prerequisites) console.log(ok ? 'PASS' : 'BLOCKED', label)
if (existsSync(ledgerPath)) {
  const db = new Ledger(ledgerPath)
  try {
    const { spent, pending, available } = db.balance()
    console.log({ spentUpperCny: spent / 1e8, pendingCny: pending / 1e8, availableCny: available / 1e8 })
  } finally { db.close() }
} else console.log('BLOCKED Shared budget missing')
console.log('NOT RUN collect both → summarize → direct → ask one')
console.log('NOT RUN early summary → transfer selected answer → restart and verify originals')
console.error('BLOCKED See docs/v2-delivery.zh.md. No new calls made.')
process.exitCode = 2
