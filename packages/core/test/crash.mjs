import { Chorus, SQLiteStore } from '../src/index.ts'
const store = new SQLiteStore(process.argv[2])
const chorus = new Chorus({ store, browser: { async execute() {
  // Simulate death after the transport has accepted a send, before its ACK.
  process.kill(process.pid, 'SIGKILL')
} } })
await chorus.query(process.argv[3], 'interrupted', ['A']).done
