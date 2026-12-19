import { existsSync } from 'node:fs'
import { reportLiveBalance } from './report.mjs'

// This branch has no approved site registrations. Never substitute the
// loopback fixtures or the one-question driver smoke for a real journey.
const prerequisites = [
  ['Plugin archive', existsSync('dist/dsh-plugin-chorus-2.0.0-dev.tgz')],
  ['Two approved and tested websites', false],
  ['On-site comparison', false]
]
for (const [label, ok] of prerequisites) console.log(ok ? 'PASS' : 'BLOCKED', label)
reportLiveBalance()
console.log('NOT RUN collect both → summarize → direct → ask one')
console.log('NOT RUN early summary → transfer selected answer → restart and verify originals')
console.error('BLOCKED See docs/v2-delivery.zh.md. No new calls made.')
process.exitCode = 2
