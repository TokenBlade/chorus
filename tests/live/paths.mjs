import { userInfo } from 'node:os'
import { join } from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'

export const acceptance = join(userInfo().homedir, 'Library/Application Support/ChorusV2-Acceptance')
export const ledgerPath = join(acceptance, 'v2-mvp-budget.sqlite')
export function checkDirectory() {
  const stat = lstatSync(acceptance)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) ||
      realpathSync(acceptance) !== acceptance) throw Error('Unsafe acceptance directory')
}
