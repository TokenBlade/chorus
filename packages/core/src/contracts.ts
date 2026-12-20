// Thread is a stable local handle. Adapters must independently verify the
// remote thread, this exact submission and completion before reporting yes.
export type Fact = 'yes' | 'no' | 'unknown'
export type Operation = 'send' | 'verify' | 'observe' | 'collect'
export interface Target {
  service: string
  thread: string
  request: string
}
export interface Request extends Target {
  previousRequest?: string
  turn: string
  question: string
  deadline: number
  operation: Operation
  attempt: string
}
export interface Evidence {
  received: Fact
  generated: Fact
  collected: Fact
  reason?: string
  // Only positive evidence of non-delivery may authorize a resend.
  recoverable?: boolean
  answer?: Target & {
    body: string
    message: string
    url?: string
    quality: 'complete' | 'incomplete'
  }
}
export interface Browser {
  execute(request: Readonly<Request>, canSend?: () => boolean): Promise<Evidence>
}
export interface Driver {
  readonly model: string
  generate(input: {
    kind: 'direct' | 'summary'
    question: string
    materials: { service: string, body: string }[]
    history: { question: string, body: string }[]
  }): Promise<string>
}
export interface Clock {
  now(): number
  after(ms: number, callback: () => void): () => void
}
export interface Turn {
  id: string
  session: string
  ordinal: number
  question: string
  kind: 'direct' | 'query'
  targets: Target[]
  deadline: number
  auto: boolean
}
export interface Attempt extends Request, Omit<Evidence, 'answer'> {
  number: number
  started: number
  finished?: number
}
export interface Reply extends NonNullable<Evidence['answer']> {
  id: string
  attempt: string
  at: number
}
export type Trigger = 'manual' | 'complete' | 'exhausted' | 'deadline'
export interface Output {
  trigger: Trigger | 'direct'
  selected: string[]
  missing: { service: string, reason: string }[]
  model?: string
  started: number
  finished?: number
  status: 'pending' | 'unknown' | 'done' | 'empty' | 'disabled'
  body?: string
}
export interface Snapshot extends Turn {
  attempts: Attempt[]
  replies: Reply[]
  output?: Output
}
export interface Store {
  createSession(): string
  submit(session: string, question: string, services: string[], auto: boolean, deadline: number): Turn
  history(session: string): Snapshot[]
  read(id: string): Snapshot
  start(request: Request, at: number): Attempt
  finish(attempt: Attempt, evidence: Evidence, at: number): void
  claim(id: string, trigger: Output['trigger'], at: number, model?: string): Output | undefined
  settle(id: string, at: number, body?: string): void
}
