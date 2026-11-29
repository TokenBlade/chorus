/**
 * Dev CLI: reparse stored raw captures with the current wire parsers.
 *
 * better-sqlite3 is compiled for Electron's ABI, so run this through Electron's
 * Node runtime:
 *   npm run replay:captures -- --db <path/to/app.db> [--provider kimi] [--since ISO] [--dry-run]
 */
import fs from 'fs'
import path from 'path'
import { createTables } from '../src/main/db/schema'
import type { DbLike } from '../src/main/db/sql'
import { CaptureStore } from '../src/main/capture/store'
import { CaptureNormalizer } from '../src/main/capture/normalizer'
import { createDefaultWireRegistry } from '../src/main/capture/adapters'
import { replayCaptures } from '../src/main/capture/replay'
import type { ProviderName } from '../src/main/types/provider'
import type { RawCapture } from '../src/main/types/capture'

type Args = {
  db?: string
  provider?: string
  since?: string
  status?: string
  limit?: number
  offset?: number
  dryRun: boolean
  help: boolean
}

const PROVIDER_ALIASES: Record<string, ProviderName> = {
  chatgpt: 'chatgpt',
  claude: 'claude',
  deepseek: 'deepseek',
  kimi: 'moonshot',
  moonshot: 'moonshot',
  zai: 'zai',
  gemini: 'gemini',
}

const STATUSES: RawCapture['status'][] = ['raw', 'parsed', 'parse_failed', 'ignored']

function parseArgs(argv: string[]): Args {
  const args: Args = { dryRun: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') args.help = true
    else if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--db') args.db = argv[++i]
    else if (arg === '--provider') args.provider = argv[++i]
    else if (arg === '--since') args.since = argv[++i]
    else if (arg === '--status') args.status = argv[++i]
    else if (arg === '--limit') args.limit = Number(argv[++i])
    else if (arg === '--offset') args.offset = Number(argv[++i])
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return args
}

function validate(args: Args): { provider?: ProviderName; status?: RawCapture['status'] } {
  if (!args.db) throw new Error('--db is required')

  let provider: ProviderName | undefined
  if (args.provider) {
    provider = PROVIDER_ALIASES[args.provider.toLowerCase()]
    if (!provider) {
      throw new Error(
        `Unknown --provider "${args.provider}". Expected one of: ${Object.keys(PROVIDER_ALIASES).join(', ')}`
      )
    }
  }

  let status: RawCapture['status'] | undefined
  if (args.status) {
    if (!STATUSES.includes(args.status as RawCapture['status'])) {
      throw new Error(`Unknown --status "${args.status}". Expected: ${STATUSES.join(', ')}`)
    }
    status = args.status as RawCapture['status']
  }

  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit <= 0)) {
    throw new Error('--limit must be a positive integer')
  }
  if (args.offset !== undefined && (!Number.isInteger(args.offset) || args.offset < 0)) {
    throw new Error('--offset must be a non-negative integer')
  }
  if (args.since && Number.isNaN(Date.parse(args.since))) {
    throw new Error('--since must be an ISO date')
  }

  return { provider, status }
}

function usage(): void {
  console.log(`Usage: npm run replay:captures -- --db <app.db> [options]

Options:
  --db <path>         Path to an existing Chorus app.db (required)
  --provider <name>   chatgpt|claude|deepseek|kimi|moonshot|zai (gemini has no parser)
  --since <iso>       Only captures at/after this timestamp
  --status <status>   Filter captures by status (raw|parsed|parse_failed|ignored)
  --limit <n>         Max captures (default 500)
  --offset <n>        Skip N captures (for paging beyond 1000)
  --dry-run           Parse only; open the DB read-only and write nothing
  -h, --help          Show this help
`)
}

function assertSchemaHasCaptures(db: DbLike): void {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='captures'").get()
  if (!row) throw new Error('This database has no captures table; is it a Chorus app.db?')
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }
  const { provider, status } = validate(args)

  const dbPath = path.resolve(args.db!)
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database not found: ${dbPath} (refusing to create a new one)`)
  }

  const BetterSqlite3 = require('better-sqlite3')
  const db = new BetterSqlite3(dbPath, args.dryRun ? { readonly: true } : {}) as DbLike & {
    pragma: (sql: string) => unknown
    close: () => void
  }

  try {
    db.pragma('busy_timeout = 5000')
    if (args.dryRun) {
      assertSchemaHasCaptures(db)
    } else {
      // Idempotent DDL/migrations for users running against an older schema.
      // Failures are real (lock/corruption) and must not be swallowed.
      createTables(db)
    }

    const capturesDir = path.join(path.dirname(dbPath), 'captures')
    const store = new CaptureStore({ baseDir: capturesDir, db })
    const normalizer = new CaptureNormalizer({ db })
    const registry = createDefaultWireRegistry()

    const results = replayCaptures({
      db,
      store,
      normalizer,
      registry,
      provider,
      since: args.since,
      status,
      limit: args.limit,
      offset: args.offset,
      dryRun: args.dryRun,
    })

    console.log(JSON.stringify({ dryRun: args.dryRun, count: results.length, results }, null, 2))
    const failures = results.filter((result) => result.error && result.error !== 'NO_PARSER')
    if (failures.length > 0) process.exitCode = 1
  } finally {
    db.close()
  }
}

main().catch((err) => {
  console.error(`[replay] ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
