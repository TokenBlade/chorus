import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ledger, campaign, hold } from './ledger.mjs'
import { ledgerPath } from './paths.mjs'
import { singleRequest } from './gate.mjs'

if (process.env.CHORUS_SMOKE !== 'once') throw Error('Smoke not enabled')
globalThis.fetch = singleRequest(globalThis.fetch, () => {
  const db = new Ledger(ledgerPath)
  try {
    if (db.pending(campaign) !== hold) throw Error('Missing reservation')
  } finally { db.close() }
  writeFileSync(join(process.env.HOME, 'dispatched'), '1', { mode: 0o600, flag: 'wx' })
})
