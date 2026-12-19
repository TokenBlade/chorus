import { checkDirectory, ledgerPath } from './paths.mjs'
import { singleRequest, markDispatch } from './gate.mjs'

if (process.env.CHORUS_SMOKE !== 'once') throw Error('Smoke not enabled')
globalThis.fetch = singleRequest(globalThis.fetch, () => {
  checkDirectory()
  markDispatch(ledgerPath, process.env.HOME)
})
