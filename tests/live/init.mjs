import { checkDirectory, ledgerPath } from './paths.mjs'
import { initialize } from './ledger.mjs'
if (process.argv[2] !== '--confirmed-no-prior-spend') throw Error('Confirm prior spend first')
checkDirectory()
initialize(ledgerPath)
console.log('Initialized one persistent V2 MVP ledger')
