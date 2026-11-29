# Chorus 采集与综述 —— 跨 Agent / 跨 Session 开发执行计划

| 项目 | 内容 |
| --- | --- |
| 依据 | [`docs/capture-synthesis-design.md`](./capture-synthesis-design.md) |
| 分支 | `dev`（已存在，当前 HEAD `9cd80c1`） |
| 状态 | M0 前（计划待审核） |
| 模型 | 实现：deepseek-flash（lead）；独立评审：Kimi K3（`kimi-code-subscription/k3`） |
| 评审上限 | 每个评审任务最多 3 轮；评审者无响应最多重试 1 次，仍失败则跳过并记录 |

本文件是唯一执行入口。**新 session / 新 coding agent 接手时，先读本文件，再读设计文档，然后从「里程碑状态」中第一个未完成项继续。** 所有实现、验证、评审、提交都必须回写本文件的「执行日志」与「里程碑状态」。

---

## 0. 环境与基线（已核实）

- 工作目录：`/Users/shaoruchen/Documents/workspace/chorus`；Electron + electron-vite + React 18 + better-sqlite3 12 + Playwright 1.58。
- Node v24.13.0；`better-sqlite3` 已按 Electron ABI 重编译，**不能**在裸 Node 下 `require`。
  - 因此 DB 相关单测使用 Node 内置 `node:sqlite`（`DatabaseSync`）配合 `DbLike` 结构类型，**不得**为了测试去 `npm rebuild`（会破坏 Electron 运行）。
- 基线验证（2026-11-29）：
  - `npm test`：3 个文件 / 47 个用例通过。
  - `npx tsc -p tsconfig.node.json --noEmit`：**9 个既存错误**（turndown-plugin-gfm 无类型、Turndown filter `svg`、`innerText` on `Element`、`browserSessionManager` 的 null 收窄）。M0 必须先清零，否则后续无法用类型检查做门禁。
  - `npm run build`（electron-vite，esbuild 不做类型检查）预期可用；M0 后作为每个里程碑门禁。
- 远端：`origin git@github.com:TokenBlade/chorus.git`；`dev` 尚未推送，首次推送用 `git push -u origin dev`。
- 工作区里 `tmp/*.yml` 是临时 profile 配置，**不提交**，M0 将其加入 `.gitignore`。

### 0.1 不可协商的约束

1. **不新增 npm 依赖**（设计 D8）；SSE/JSON/WS/PRNG/HTTP 全部手写或 Node 内置。
2. **不做破坏性迁移**：新表 `IF NOT EXISTS`，新列按 `pragma_table_info` 检查后 `ALTER TABLE ADD COLUMN`；迁移可重复执行。
3. **不记录 Cookie / Authorization / 请求头**；raw 只存 URL、method、content-type、HTTP status、请求体、响应体。
4. **recorder 回调不阻塞页面**：只入队；解析/写库在串行队列中。
5. **现有「从 Chorus 发送」流程不得回归**：适配器默认行为不变；旧 `provider_results` 表保留并同步。
6. **所有 IPC 返回 `{ success, data?, error? }`**；preload 只暴露白名单方法，不暴露 Node API。
7. **UI 文案全部走 i18n**（`en`/`zh` 两份）。
8. **不偷偷上传**：Synthesis 只有用户点击后才执行；web 执行会把 prompt 发给所选 provider，local 走本机。

### 0.2 验证命令（每个里程碑必须全绿）

```bash
npx tsc -p tsconfig.node.json --noEmit     # 主进程 + preload
npx tsc -p tsconfig.web.json --noEmit      # renderer
npm test                                    # vitest
npm run build                               # electron-vite 三端构建
```

手工冒烟无法在本环境自动执行，必须把步骤写进里程碑验收，交给有 GUI 的 session 按步骤跑。

---

## 1. 评审协议（Kimi K3）

### 1.1 触发时机

- **R0**：本计划写完后、写实现代码前。
- **R1**：M1（Phase 1）代码完成、准备里程碑提交前。
- **R2**：M2（Phase 2）代码完成、准备里程碑提交前。
- **R3**：M3（Phase 3）代码完成、准备里程碑提交前。
- **R4**：M4（Phase 4，若执行）代码完成、准备提交前。
- 若某里程碑计划发生**实质变更**（表结构、IPC 契约、安全边界），先改本文件并追加一次评审（计入该任务 3 轮上限）。

### 1.2 调用方式

- 用 `subagent` 新建独立评审 agent，显式指定 `provider: kimi-code-subscription`、`model: k3`，`cwd` 为仓库根目录。
- 评审者**只读**，提示词中明确：`Do not modify any files. Review only.`
- 首轮提示词必须包含：设计文档路径、本计划路径、待审文件清单、`git diff` 范围、验证命令与结果、输出格式。
- 输出格式固定：

```text
VERDICT: APPROVE | BLOCK
BLOCKERS: <必须修复，逐条含文件:行>
MAJOR: <建议本轮修复>
MINOR: <可后续>
NOTES: <可选>
```

- 同一评审任务后续轮次用 `send_message` 回到同一个 reviewer，附上「已修复项 + 新 diff + 验证结果」，要求其重新给 verdict。
- **轮次计数**：reviewer 每给一次 verdict 算 1 轮，最多 3 轮。3 轮后仍 BLOCK：尽最大努力修复，记录未解决问题，**不再等评审**，继续执行。
- **无响应**：等待超时或 agent 失败 → 用同一 prompt 重发一次（新 subagent 或 `send_message` 均可）；仍失败 → 跳过该评审，在 `docs/reviews/index.md` 记录 `SKIPPED (unresponsive)`，继续执行。
- 评审记录落盘到 `docs/reviews/R<n>-<milestone>.md`：轮次、verdict、问题、处理方式、最终状态。**评审通过不是 merge 的替代品；验证命令必须自己跑绿。**

---

## 2. 目标架构与模块边界（实现契约）

```text
主进程
  capture/
    store.ts       纯逻辑：raw 落库、>2MB 文件溢出、hash、保留清理、串行队列
    recorder.ts    纯逻辑 + Playwright 类型：context/page 监听 → store → adapter.parse → normalizer
    normalizer.ts  纯逻辑：parsed messages → conversation/query/provider_messages（幂等）
    registry.ts    provider 识别 + wire adapter 注册/打分
    adapters/      sse.ts + 每家 adapter + types.ts
  services/
    captureService.ts   组装 store/registry/recorder/normalizer，暴露单例与事件
    hotkeys.ts          全局热键注册
    manualCapture.ts    剪贴板 + 可见 tab + 手动归档
  synthesis/
    prompt.ts       纯函数：匿名化、随机排序、token 预算、prompt 模板、输出解析
    service.ts      选源、构建、执行、落库、事件
    executors/web.ts | local.ts | api.ts
  settings/store.ts JSON 设置（原子写）
  db/
    sql.ts          DbLike / SqlStatement / getColumns
    schema.ts       新表 + 幂等迁移
    captureRepo.ts  captures / provider_messages / 视图查询
    synthesisRepo.ts
渲染进程
  components/CaptureBoard.tsx
  components/SynthesisPanel.tsx
  hooks/useCaptureEvents.ts
```

### 2.1 新增类型（先写类型，后写实现）

`src/main/types/capture.ts`：

```ts
export type CaptureSource = 'wire_sse' | 'wire_ws' | 'wire_json' | 'clipboard' | 'dom' | 'accessibility' | 'api'
export type CaptureLifecycle = 'capturing' | 'captured' | 'manual' | 'parse_failed' | 'missing' | 'waiting'
export type Role = 'user' | 'assistant' | 'system' | 'synthesis'

export type RawCapture = {
  id: string; provider: ProviderName; url: string; method?: string
  contentType?: string; httpStatus?: number
  requestBody?: string; responseBody?: string; bodyPath?: string; bodyHash?: string
  capturedAt: string; parserVersion?: string
  status: 'raw' | 'parsed' | 'parse_failed' | 'ignored'; error?: string
}

export type CapturedMessage = {
  provider: ProviderName; threadId?: string; threadUrl?: string
  providerMessageId?: string; role: Role
  contentMarkdown: string; thinkingText?: string
  createdAt?: string; captureSource: CaptureSource; confidence?: number
}

export type WireParseResult = {
  conversationId?: string
  threadUrl?: string
  messages: CapturedMessage[]
  status?: 'parsed' | 'parse_failed' | 'ignored'
  error?: string
  meta?: Record<string, unknown>
}

export type CaptureTurnSlot = {
  provider: ProviderName
  status: CaptureLifecycle
  messageId?: string
  charCount?: number
  capturedAt?: string
  captureSource?: CaptureSource
  threadUrl?: string
  error?: string
}

export type CaptureTurnView = {
  turnId: string; conversationId?: string; prompt: string; createdAt: string
  slots: CaptureTurnSlot[]
}

export type ProviderMessageView = {
  id: string; conversationId?: string; turnId?: string
  provider: ProviderName; role: Role
  contentMarkdown: string; contentHash: string; thinkingText?: string
  threadUrl?: string; providerMessageId?: string
  captureSource: CaptureSource; capturedAt: string
}

export type CaptureEvent =
  | { type: 'message'; message: ProviderMessageView }
  | { type: 'status'; provider: ProviderName; status: CaptureLifecycle; turnId?: string; threadUrl?: string }
  | { type: 'error'; provider: ProviderName; error: string }
```

`src/main/types/synthesis.ts`：

```ts
export type SynthesisExecutor = 'web' | 'local' | 'api'
export type SynthesisStrategy = 'single_pass' | 'map_reduce'
export type SynthesisMode = 'balanced' | 'concise' | 'critical'
export type SynthesisStatus = 'pending' | 'running' | 'completed' | 'failed'

export type SynthesisOutput = {
  consensus: string; disagreements: string; uniqueInsights: string
  finalAnswer: string; uncertainties: string
  citationCoverage: number; rawMarkdown: string
}

export type SynthesisRunView = {
  id: string; conversationId: string; turnId: string
  synthesizerProvider?: string; synthesizerModel?: string
  strategy: SynthesisStrategy; mode?: SynthesisMode
  output?: string; originalOutput?: string
  parsed?: SynthesisOutput
  sources: { label: string; messageId: string; provider: string; threadUrl?: string; charCount: number }[]
  status: SynthesisStatus; error?: string
  createdAt: string; completedAt?: string; editedAt?: string
}

export type LabeledSource = { label: string; provider: ProviderName; messageId: string; text: string; threadUrl?: string }
```

`src/main/types/settings.ts`：`AppSettings` 字段见 §3.5。


### 2.2 DB 契约（与设计 §8 一致，新增可空辅助列需在评审中说明）

新表：`captures`、`provider_messages`、`synthesis_runs`、`synthesis_sources`，字段/索引严格按设计 §8.2。

新列：
- `conversations.origin TEXT NOT NULL DEFAULT 'chorus'`
- `conversation_provider_threads.provider_conversation_id TEXT`
- `conversation_provider_threads.last_seen_at TEXT`
- `provider_results.message_key TEXT / capture_source TEXT / capture_id TEXT / extraction_meta_json TEXT`

`conversations.origin` 允许值 `chorus | captured | synthesis`；MVP 只产生 `chorus` 与 `captured`，`synthesis` 为后续「独立综述会话」预留，不要求本阶段写入。`captures` 表不新增 turn/conversation 列（避免偏离设计）；Board 的 `parse_failed` 状态按 §2.4 的时间窗推导。

新增索引：`idx_threads_provider_conv(provider, provider_conversation_id)`。

幂等键（**对设计 §8.4 的一处有意加强，需在评审中保留说明**）：

```ts
threadRef = provider_conversation_id ?? normalizedThreadUrl ?? '-'
baseKey({ provider, threadRef, providerMessageId, role, contentHash, turnId })
  = providerMessageId
      ? `${provider}:${threadRef}:${providerMessageId}`
      : `${provider}:${threadRef}:${role}:${turnId}:${contentHash}`
```

- **有 providerMessageId 时**用设计原键（provider 保证 id 唯一）。
- **无 providerMessageId 时**加入 `role + turnId`。原因：同一 thread 里重复的「继续」、identical regenerate、热键重复复制同一段文本，如果只按 contentHash 会跨轮碰撞，导致后一轮 capture 显示 missing。加入 turnId 后，同一轮内的重复帧仍幂等，跨轮不再互相吞掉。
- 该加强只在消息已经能映射到 turn 后计算（normalizer 先保证 turn，再算 key）；手动捕获显式指定 turnId，语义一致。若未来需要跨轮去重，另立任务，不弱化当前幂等。
- `contentHash = sha256(content.trim())`。
同一 key：
- 内容 hash 相同 → 只更新 `captured_at`；
- 不同且新内容更长 → 覆盖内容并更新 hash；否则保留旧内容；
- 空内容永不入库。

### 2.3 事件与 IPC 契约

Renderer → Main（`ipcMain.handle`，返回 `{success,data?,error?}`）：

| channel | 入参 | 出参 |
| --- | --- | --- |
| `capture-list-turn` | `turnId` | `{ view: CaptureTurnView }` |
| `capture-manual` | `{ turnId?, provider?, text? }` | `{ messageId, provider, conversationId, turnId, charCount }` |
| `capture-paste` | `{ turnId, provider }` | 同上（**始终**读主进程剪贴板） |
| `capture-delete` | `messageId` | `{}` |
| `capture-reparse` | `captureId` | `{ status, messages }` |
| `capture-open-thread` | `provider, url?` | `{}` |
| `set-active-conversation` | `conversationId \| null` | `{}` |
| `settings-get` | — | `{ settings }` |
| `settings-set` | `Partial<AppSettings>` | `{ settings }` |
| `synthesis-run` | `{ conversationId, turnId, messageIds?, executor, synthesizerProvider?, model?, mode }` | `{ synthesisId }` |
| `synthesis-get` | `id` | `{ run: SynthesisRunView }` |
| `synthesis-list` | `conversationId` | `{ runs }` |
| `synthesis-update` | `{ id, output }` | `{ run }` |

实现细节（避免歧义）：
- `capture-manual`：`text` 非空则用它；为空则读主进程剪贴板（兼容热键路径）。`capture-paste` 只读剪贴板，忽略 `text`。
- `capture-open-thread`：主进程 `ensurePage(provider)` 后 `page.bringToFront()`；若传入 `url` 且与当前 URL 不同，先 `acquireProviderLock(provider)` 再 `page.goto(url, { waitUntil: 'domcontentloaded' })`（避免干扰正在流式输出的 tab；锁内失败只返回错误，不重试）。
- `set-active-conversation`：renderer 在「新建/选中/切回」时上报，main 进程保存 `activeConversationId`（内存态），normalizer 用于映射第 3 步。窗口重载后 renderer 会重新上报；main 不持久化。
- `capture-reparse`：读 raw → 当前 registry adapter 重新 parse → normalizer upsert，返回差异计数；raw 不改。

Main → Renderer：
- `capture-event`：上述 `CaptureEvent`；
- `synthesis-event`：`{type:'status'|'completed'|'error', synthesisId, ...}`。

Preload 增加同名 camelCase wrapper，保持 `window.electronAPI` 风格；`App.tsx` 的全局声明同步扩展。

### 2.4 状态派生规则（CaptureBoard 槽位）

对某个 turn 的每个 provider：
1. 该 turn + provider 有 `provider_messages`（取最新）：
   - `capture_source === 'clipboard'` → `manual`
   - 否则 → `captured`
2. 否则，该 turn + provider 有旧 `provider_results`（`content_text` 非空）→ `captured`，来源标 `dom`（M1 在 wire 接入前的兼容显示，避免 Board 默认视图把已成功发送的 turn 显示成红色 missing）
3. 否则，内存态 `activeCaptures` 命中且该 turn 创建时间之后 → `capturing`
4. 否则，存在该 provider 在 `turn.createdAt - 60s` 之后、`status='parse_failed'` 的 capture → `parse_failed`
5. 否则 → `missing`

`activeCaptures` 以 `Page -> Set<provider>` 维护，避免两家不同 provider 或同一 provider 的两个 tab 互相覆盖；`getTurnCaptureView` 只接收扁平化后的 `Set<provider>`，不做页面生命周期判断。

---

## 3. 里程碑详细任务

### M0：基线清零与护栏

| 任务 | 文件 | 步骤 | 验收 |
| --- | --- | --- | --- |
| M0.1 | `.gitignore` | 加 `/tmp/` | `git status` 不再出现 tmp |
| M0.2 | `src/main/types/turndown-plugin-gfm.d.ts` | `declare module 'turndown-plugin-gfm'` | tsc 少 1 错 |
| M0.3 | `baseAdapter.ts` | `filter: 'svg' as Filter` 或改函数；确认 Turndown 类型 | tsc 通过 |
| M0.4 | `moonshotAdapter.ts`、`zaiAdapter.ts` | `(el as HTMLElement).innerText` | tsc 通过 |
| M0.5 | `browserSessionManager.ts` | `contextLaunchPromise` 内 `const ctx = await ...; if (!ctx) throw`；确保返回非 null | tsc 通过 |
| M0.6 | `package.json` | 加 `"typecheck": "tsc -p tsconfig.node.json --noEmit && tsc -p tsconfig.web.json --noEmit"` | 命令可用 |
| M0.7 | `src/main/types/node-sqlite.d.ts` | 为 Node 内置 `node:sqlite` 补最小类型（`DatabaseSync` 的 `exec/prepare`），供测试导入 | tsc 通过；测试可 `import { DatabaseSync } from 'node:sqlite'` |
| M0.8 | `docs/reviews/index.md`、`docs/reviews/R0-plan.md` | 建目录与索引；记录 R0 计划评审（轮次/verdict/处理） | 有 verdict 与处理记录 |

验证：§0.2 四条命令全绿；`npm test` 47 用例仍通过。
提交：`chore: establish clean typecheck baseline`。

### M1：Phase 1 —— 采集底座 + 热键 + CaptureBoard

#### M1.1 DB 类型与 schema

文件：`src/main/db/sql.ts`、`schema.ts`、`db.ts`。

- `sql.ts`：显式定义可用面，**只有** `exec(sql)`、`prepare(sql)`（statement 提供 `run/get/all`）；`getColumns(db, table)` 用 `SELECT name FROM pragma_table_info(?)`。**不依赖** `db.pragma`、`db.transaction`、`db.prepare(...).pluck()` 等 better-sqlite3 专有 API。
- `schema.ts`：`createTables(db: DbLike)`；新表 + 索引；迁移函数改为 `getColumns` 并新增 §2.2 列；所有迁移可重复执行。
  - `migrateQueries` 的 `db.transaction(...)` 改为显式 `db.exec('BEGIN')` / `db.exec('COMMIT')`，catch 时 `db.exec('ROLLBACK')` 并 rethrow；保证 node:sqlite 可跑。
- `db.ts`：`db.pragma('busy_timeout = 5000')`；其余不动。
- **禁止**在 schema 中 import electron，保证可测。

验收（单测 `schema.test.ts`，node:sqlite）：
- 空库执行两次 `createTables` 不抛错；
- `captures`/`provider_messages`/`synthesis_runs`/`synthesis_sources` 表存在；
- 旧库模拟（仅旧表 + 1 条无 `conversation_id` 的 query）执行迁移：新列存在、默认值正确、既有数据保留、orphan query 被迁进 conversation（这条用例专门覆盖 `db.transaction` 移除后的路径）。
- 迁移 test 的 DB 用 `node:sqlite` 的 `DatabaseSync`，通过 `as unknown as DbLike` 适配；不加载 better-sqlite3。

#### M1.2 Capture / Synthesis 仓储

文件：`src/main/db/captureRepo.ts`、`synthesisRepo.ts`、`conversationRepo.ts`；类型来自 §2.1。

`conversationRepo.ts` 扩展（不破坏现有调用）：
- `upsertProviderThread(conversationId, provider, threadUrl, providerConversationId?, lastSeenAt?)`：新增参数可选，写新增列；旧调用行为不变。
- 新增 `findConversationByProviderConversationId(provider, providerConversationId)`、`findConversationByThreadUrl(provider, normalizedUrl)`、`createInboxConversation(provider, date)`、`getLatestQueryId(conversationId)`。
- `ConversationRecord` 增加可选 `origin`。

`captureRepo` 必备导出：

```ts
insertCapture(input, db?): RawCapture
updateCaptureStatus(id, patch, db?)
getCapture(id, db?)
listCaptures(filter: { provider?, status?, since?, limit? }, db?)
insertProviderMessage(input, db?): { id, inserted: boolean }
getProviderMessage(id, db?)
findProviderMessageByKey(key, db?)
listMessagesForTurn(turnId, db?)
listMessagesByThread(provider, threadRef, db?)
latestMessageForTurnProvider(turnId, provider, db?)
deleteProviderMessage(id, db?)           // 同步删除/置空引用
getTurnCaptureView(turnId, activeProviders, activeMap, db?): CaptureTurnView
findRecentParseFailure(provider, sinceIso, db?)
```

`insertProviderMessage` 内实现幂等 upsert（§2.2），返回 `inserted=false` 表示命中去重。
`getTurnCaptureView` 按 §2.4 派生六槽位；`activeMap` 由调用方传入，仓储不依赖 recorder。

`synthesisRepo`：`insertRun`、`updateRun`、`getRun`、`listRunsByConversation`、`replaceSources`、`listSources`、`getRunView`、`parseSourcesJson`。

验收（单测）：幂等、较长内容覆盖、空内容拒绝、槽位状态派生、旧 `provider_results` 回退显示、新表 CRUD、迁移后 FK 可用。

#### M1.3 Normalizer（M1 先做「映射骨架」，M2 扩展解析结果）

文件：`src/main/capture/normalizer.ts`。

**必须在 M1 就抽出，供 M1.6 手动捕获与 M2.5 wire 解析共用；禁止两处各写一套 Inbox/thread/turn 逻辑。**

```ts
export class CaptureNormalizer {
  constructor(opts: { db?: DbLike; emit?: (e: CaptureEvent) => void; activeConversationId?: () => string | null })
  resolveConversation(input: { provider; threadUrl?; providerConversationId? }): { conversationId; created: boolean }
  resolveTurn(conversationId: string, opts: { prompt?: string; role: Role; provider: ProviderName }): string
  insertMessage(input: { capture?: RawCapture; conversationId; turnId; message: CapturedMessage }): { id; inserted }
  normalizeParsed(capture: RawCapture, parsed: WireParseResult): NormalizeResult
}
```

- `resolveConversation` 顺序：
  1. `provider + provider_conversation_id`
  2. `provider + normalized thread_url`
  3. `activeConversationId()` 且该 conversation 的 thread URL 与输入匹配
  4. 创建 Inbox：`title='[Captured] <label> <YYYY-MM-DD HH:mm>'`、`origin='captured'`、upsert thread（含 `provider_conversation_id`/`last_seen_at`）
- URL 归一化：小写 host、去 query/hash、去尾 `/`。**写 thread_url 时归一化一次；比较时对库内旧值也做同样归一化后再比**（旧发送流程写入的是原始 URL，不能假定已归一化）。
- `resolveTurn` 必须**按 role 区分**（设计 §6.7 第 4 步）：
  - `role='user'`：若最近 query prompt 相同且其后没有该 provider assistant → 复用；否则新建 query(prompt)。
  - `role='assistant'`（含手动热键、wire assistant）：**复用该 conversation 最近一条 query，不要求 prompt 相同**；如果一条 query 都没有，才新建 `(captured)`。这样热键连续按、多 provider 先后捕获都落到同一个 turn，不会每次新建 `(captured)` 造成 turn 垃圾；也不会让用户的真实 turn 槽位显示 missing。
  - wire 多消息归组时额外优先「最近一个尚未被该 provider 占用的 user query」，找不到再退回最近 query，再退回 `(captured)`（M2.5）。
- `insertMessage`：`capture` 可选（手动捕获没有 captures 行，`capture_id` 允许 NULL）；先有 turn 再算 message_key（§2.2），复用 `captureRepo.insertProviderMessage`。
- M1 只需支持单条手动消息；M2.5 实现 `normalizeParsed` 的多消息归组。

验收（单测）：Inbox 创建、thread id/URL 匹配、active conversation 匹配、turn 复用/新建、单条插入幂等。

#### M1.4 CaptureStore

文件：`src/main/capture/store.ts`。

```ts
export class CaptureStore {
  constructor(opts: { baseDir: string; db?: DbLike; maxBodyBytes?: number; queueLimit?: number; bodyReadTimeoutMs?: number; now?: () => Date })
  enqueueCapture(input: IncomingCapture): void   // 入内存队列，>queueLimit 丢最旧并 warn/emit
  idle(): Promise<void>                          // 等待队列清空，测试/退出用
  flush(): Promise<void>
  readBody(capture: RawCapture): string | undefined
  cleanupExpiredRaw(retentionDays: number): number
}
```

- `IncomingCapture` 可含 `readBody: () => Promise<string>`；store 在工作队列里 await。
- **body 读取超时默认 600_000ms**（与现有 orchestrator `DEFAULT_TIMEOUT_MS` 对齐），可通过 `bodyReadTimeoutMs`/settings 配置。原因：Playwright 的 `response.text()` 对 SSE 要等流结束，60s 会系统性地丢掉所有长回答，直接违反 G2/G3。超时后仍插 raw（`status='parse_failed'`，`error='NO_BODY ...'`），并 emit error；**绝不在超时后静默丢行**。
- wire 接入时优先等待 response 完成：`await res.finished()`（带同一超时）或直接 `res.text()`；两者都失败才记 `NO_BODY`。CDP 流式兜底留作 M4 可选，不在 MVP 阻塞。
- body > `maxBodyBytes`（默认 2MB）写 `<baseDir>/<yyyy-mm>/<sha256>.txt`，DB 存 `body_path`、`body_hash`；否则存 `response_body`。
- 请求体截断上限 256KB（prompt 足够），不存 headers。
- 队列是串行 promise chain；`enqueue` 永不抛。
- **队列满丢最旧时**：`console.error` + emit `{type:'error', provider, error:'QUEUE_OVERFLOW'}`（设计 §14 允许背压，但必须可观测）。
- `cleanupExpiredRaw`：删除文件 + 将 `response_body/body_path` 置 NULL（保留行与 provider_messages 引用）。

验收（单测）：小 body 落库、大 body 落文件且可读、readBody 失败/超时仍插行、队列上限丢最旧且可观测、cleanup 删文件且置空。

#### M1.5 设置

文件：`src/main/settings/store.ts`、`src/main/types/settings.ts`。

```ts
type AppSettings = {
  captureMode: 'auto+manual' | 'manual'
  hotkey: string
  rawRetentionDays: number
  maxBodyBytes: number
  bodyReadTimeoutMs: number      // 默认 600000
  syncProviderResults: boolean
  anonymizeSources: boolean
  synthesis: {
    executor: 'web' | 'local' | 'api'
    synthesizerProvider: ProviderName
    mode: 'balanced' | 'concise' | 'critical'
    localEndpoint: string      // http://127.0.0.1:11434
    localModel: string         // llama3.1
    maxInputTokens: number     // 120000
    keepSynthesisTab: boolean
  }
}
```

- 文件：`<userData>/settings.json`；`loadSettings(filePath)`、`saveSettings(patch)`、`DEFAULT_SETTINGS`。
- 原子写：写 `.tmp` 后 rename；坏 JSON 回退默认并保留 `.bak`。
- 纯函数模块接受 filePath，避免 import electron；生产由 `captureService` 用 `app.getPath('userData')` 组装。

验收（单测）：默认值、patch 深合并、损坏 JSON 回退、重启后保持。

#### M1.6 手动捕获 + 热键

文件：`src/main/services/manualCapture.ts`、`src/main/hotkeys.ts`、`src/main/capture/registry.ts`（provider 识别部分）。

- `providerFromUrl(url): ProviderName | null`：host 映射：
  `chatgpt.com|chat.openai.com → chatgpt`，`claude.ai → claude`，`gemini.google.com → gemini`，
  `chat.deepseek.com → deepseek`，`kimi.com|www.kimi.com|moonshot.cn → moonshot`，
  `chat.z.ai|z.ai → zai`；未知返回 null。
- `findVisiblePage(context)`：遍历 `context.pages()`，`page.evaluate(() => document.visibilityState === 'visible')`；异常/无结果时用最后打开且未关闭的 page。
- `captureFromClipboard()`：clipboard 为空 → `CLIPBOARD_EMPTY`，不写库；provider 未知 → `NO_PROVIDER`；**调用 `CaptureNormalizer.resolveConversation` + `resolveTurn(..., { role:'assistant' })`**（复用最近 turn，不新建 `(captured)`；不重复实现 Inbox 逻辑）；插入 `provider_messages`（`capture_source='clipboard'`、`confidence=1.0`、message_key 按 §2.2）；normalizer 内同步 `provider_results`；发 `capture-event` + `new Notification`。
- `captureManualToTurn({turnId, provider, text})`：UI 粘贴路径；turn 必须存在，provider 必须合法；thread URL 取 conversation thread；走同一个 normalizer `insertMessage`。
- `hotkeys.ts`：从 settings 读 `hotkey`（默认 `CommandOrControl+Shift+9`），`globalShortcut.register` 防重入；`unregisterAll()` 于 `will-quit`；注册失败只 warn，不阻塞启动。
- 事件顺序：先落库，再 emit `message`，再发系统通知；通知失败不影响落库。

验收：单测 providerFromUrl、`captureManualToTurn` 的 turn 归属/幂等/空文本拒绝；有 GUI 时手工：六家各复制一段回答按热键，CaptureBoard 出现对应槽位；重启数据仍在。

#### M1.7 组装与 IPC

文件：`src/main/services/captureService.ts`、`src/main/index.ts`、`src/preload/index.ts`。

- `captureService.ts` 负责：构造 settings/store/repos/normalizer（M2 接入 recorder）；维护 `activeConversationId`；导出 `initCaptureService()`、`getCaptureService()`、事件广播订阅；启动时跑 `cleanupExpiredRaw(settings.rawRetentionDays)`；`dispose()` 停止热键并 `store.flush()`。
- `index.ts`：`app.whenReady()` 中 `initCaptureService()`；注册 §2.3 的 capture/settings IPC；在 `will-quit` 中**先** `await captureService.dispose()`（含 store.flush，带 10s 上限）**再** `closeAll()` / `closeDb()`，顺序不能反。
- `preload`：新增 wrapper。
- 错误码（大写字符串）按设计 §12 返回：`CLIPBOARD_EMPTY`、`NO_PROVIDER`、`TURN_NOT_FOUND`、`UNKNOWN_PROVIDER`、`NO_BODY`、`PARSE_FAILED` 等。

#### M1.8 CaptureBoard UI

文件：`src/renderer/components/CaptureBoard.tsx`、`App.tsx`、`i18n/translations.ts`、`styles/app.css`。

- 六槽位网格；状态点颜色按设计 §10.1；显示 provider、状态、字符数、来源（Auto/Manual/DOM）、捕获时间。
- 操作：`Open thread`（`capture-open-thread`）、`Paste`（`capture-paste`）、`Delete`（`capture-delete`；仅有 messageId 时可用）。
- `App.tsx` 增加视图切换 `Board | Answers`，默认 `Board`；每个 turn 渲染 `<CaptureBoard turn={...} refreshKey>` 或 `<TabbedResults>`；工具栏放切换按钮。
  - **安全前提**：§2.4 已加入旧 `provider_results` 回退，因此 M1 阶段 Board 默认视图不会把已发送成功的 turn 显示成 missing；若实现中发现回退不可行，则默认视图退回 `Answers`，不得带病上线。
- 每次选中/新建 conversation 时调用 `set-active-conversation`，`handleNewChat` 传 `null`。
- 监听 `capture-event`：`message`/`status` 时对匹配 turn 刷新；`turn-complete` 也刷新一次。
- i18n 补齐 `capture.*`（en/zh）。
- 样式跟随现有 CSS 变量/主题，不引入 CSS 框架。

#### M1.9 评审与提交

1. 跑 §0.2 全绿。
2. 写 `docs/reviews/R1-m1.md` 前先调用 reviewer（最多 3 轮）。
3. 处理意见后更新本文件「里程碑状态 / 执行日志」。
4. `git add -A`（确认无 tmp/out）→ `git commit -m "feat(capture): add capture storage, manual hotkey capture and capture board"` → `git push -u origin dev`（首次）。
5. 验收命令与手工冒烟步骤写入提交说明/评审记录。

---

### M2：Phase 2 —— Recorder + ChatGPT/Claude wire adapter + 归一化

#### M2.1 SSE 解析器

文件：`src/main/capture/adapters/sse.ts`。

```ts
export type SseEvent = { event?: string; id?: string; data: string; retry?: number }
export function parseSse(body: string): SseEvent[]
```

必须支持：`event:`、`id:`、`retry:`、多行 `data:` 拼接为 `\n`、`:` 注释、空行分帧、`\r\n`/`\n`、`data: [DONE]`、无尾随空行、冒号后可选空格、UTF-8 BOM。
**不**在通用层解析 JSON。

验收单测覆盖上述全部边界。

#### M2.2 Wire adapter 类型与注册表

文件：`src/main/capture/adapters/types.ts`、`registry.ts`。

```ts
export interface ProviderWireAdapter {
  provider: ProviderName
  parserVersion: string                 // e.g. 'chatgpt@1'
  match(url: URL, contentType?: string): number   // 0 不匹配，1 确定
  matchWebSocket?(url: URL): number
  parse(raw: RawCapture): WireParseResult
}
export class ProviderWireRegistry {
  constructor(adapters: ProviderWireAdapter[])
  matchResponse(url: URL, contentType?: string): { adapter; score } | null
  matchWebSocket(url: URL): { adapter; score } | null
  providerForUrl(url: string): ProviderName | null
  list(): ProviderWireAdapter[]
}
```

匹配：host → path 关键字（`conversation|completion|chat|completions|api`）→ content-type（`text/event-stream` 加分，`application/json` 次之）。禁止宽泛匹配所有 JSON：adapter 的 `match()` 必须给出 host+path 级判断。

#### M2.3 ChatGPT adapter

文件：`adapters/chatgpt.ts`、fixtures。

- 匹配：host `chatgpt.com`/`chat.openai.com`，path 含 `/backend-api/conversation`（含 `/backend-api/f/conversation`），content-type SSE/JSON。
- 解析：
  - `parseSse` 后逐条 `data`；`[DONE]` 结束；
  - JSON 里 `message.author.role`、`message.content.parts[]`（字符串拼接）、`message.id`、`conversation_id`、`message.create_time`；
  - 忽略 `message.author.role === 'system'|'tool'`；`recipient` 非 `all` 的忽略；
  - 同一 message id 取最长 text（流式增量重复帧）；
  - `threadUrl` 用 `https://chatgpt.com/c/<conversation_id>`（若 payload 只给 id）。
- `parserVersion = 'chatgpt@1'`。
- fixture：`chatgpt/simple.sse.txt`（含 `[DONE]`、多条 delta 全量重复、user+assistant）、`chatgpt/error.sse.txt`、`expected.json`。

#### M2.4 Claude adapter

文件：`adapters/claude.ts`、fixtures。

- 匹配：host `claude.ai`，path 含 `/completion` 或 `/chat_conversations/`，content-type SSE。
- 解析事件：`message_start`（`message.id`、`message.conversation_id`?）、`content_block_start`（type `text`/`thinking`）、`content_block_delta`（`delta.type` = `text_delta`/`thinking_delta`，`delta.text`/`delta.thinking`）、`content_block_stop`、`message_delta`、`message_stop`。
- 同一 message id 累积 text/thinking；user prompt 从请求体 JSON 中尽力取（`prompt` 字段），取不到不造 user 消息。
- `threadUrl` 从 URL path 中 `/chat/<uuid>` 提取；payload 有 `conversation_id` 优先。
- `parserVersion = 'claude@1'`。
- fixture：`claude/simple.sse.txt`、`claude/thinking.sse.txt`、`expected.json`。

#### M2.5 Normalizer（扩展 M1.3）

文件：`src/main/capture/normalizer.ts`（**M1.3 已建，禁止另起一份**）。

- 输入 `RawCapture` + `WireParseResult`；复用 M1.3 的 `resolveConversation` / `resolveTurn` / `insertMessage`。
- conversation 映射顺序沿用 M1.3（含第 3 步 `activeConversationId`，由 `set-active-conversation` IPC 提供，不再是空想机制）；thread URL 归一化一致。
- turn 映射：
  - user 消息：最近 query prompt 相同且其后没有该 provider assistant → 复用；否则新建 query；
  - assistant 消息：归到最近一个尚未被该 provider 占用的 user query；没有则取最近 query；仍没有则 `(captured)`；
  - 无法识别问题 → prompt 用 `(captured)`。
- 逐条 `insertProviderMessage`（幂等），`confidence=1.0`（wire）；**先定 turn 再算 message_key**（§2.2）。
- 同步 `provider_results`（`settings.syncProviderResults !== false`）：按 query+provider 找现有行，有则更新 content/conversation_url/status/capture 列；无则 `createFullProviderResult`（扩展输入含 capture 列）。空内容不写。M1.6 手动路径复用同一同步函数。
- 非 2xx：`httpStatus >= 400` 的 capture 仍保存 raw，但**不产生 provider_messages**，`captures.status='ignored'`，`error='HTTP_<status>'`；429/401 额外 emit `RATE_LIMITED`/`AUTH_REQUIRED`。
- 返回 `{ conversationId, turnId, messageIds, inserted, skipped }`；每插一条发 `capture-event: message`，每个 provider 首次捕获发 `status: captured`。
- 解析失败（adapter 抛错/无消息）：capture 状态 `parse_failed`，`error` 落库，发 `error` 事件；**raw 不能丢**。

验收（单测）：Inbox、thread id 匹配、URL 匹配、active conversation、turn 复用/新建、幂等、较长内容覆盖、provider_results 同步、非 2xx 不产消息、空内容跳过。

#### M2.6 Recorder

文件：`src/main/capture/recorder.ts`。

```ts
export class CaptureRecorder {
  constructor(opts: { registry; store; normalizer; emit; captureMode?: 'auto+manual'|'manual' })
  attach(context: BrowserContext): void
  detach(): void
  isAttached(): boolean
  getActiveProviders(): ProviderName[]
  attachPage(page: Page): void
  detachPage(page: Page): void
}
```

- `attach` **必须幂等**：若 `this.context === context && this.isAttached()` 直接 return；重复 attach 先 `detach()` 再挂。设计 §6.1 的 `onContextCreated` 会在 context 已存在时立即回调，崩溃重建/热重载都会重复触发，不设 guard 会重复监听、同一响应写两条 raw。
- 每个 page 用 `WeakSet<Page>` 记录已挂载，`attachPage` 同样幂等；监听器句柄存 `Map<Page, Handlers>` 以便 detach 时精确移除。
- `attach`：`context.on('page', ...)` + 现有 pages；`detach` 移除 context 监听、清理所有 page 监听。
- `attachPage`：
  - `page.on('response', res => onResponse(page, res))`：**resourceType 允许 `xhr` / `fetch` / `eventsource`**（Chromium 的 EventSource 报 `eventsource`，漏掉会丢整条流）；`registry.matchResponse`；命中第一时间 emit `status: capturing` 并记 `activePages: Map<Page, Set<ProviderName>>`；
  - 入队 `store.enqueueCapture({ provider, url, method, contentType, httpStatus, requestBody, readBody: () => res.text() })`；
  - body 到手后 `adapter.parse(raw)` → normalizer；清理该 page 的 active provider；emit 对应事件；
  - 非 2xx 由 normalizer 按 M2.5 处理（raw 保留、不产消息）；
  - `page.on('websocket', ws => attachWebSocket(page, ws))`：`framereceived` 累积文本帧（单 thread 上限 8MB，超出丢弃并 warn）；目前无 adapter 声明 ws，记录 raw 后 `status='ignored'`（M4 再启用）；二进制帧 base64 存 raw 并忽略；
  - `page.on('framenavigated')`：更新 `pageUrl`；
  - `page.on('close'/'crash')`：清理监听与 active；
- 队列/背压复用 `CaptureStore.queueLimit`；recorder 自身不要 await 任何页面操作。
- `captureMode === 'manual'`：response 事件直接忽略（热键始终可用），不读 body、不写 raw。
- 所有 handler 用 `void this.handle...()` + 最外层 try/catch，异常只 log/emit，不允许冒泡到 Playwright 事件循环。

验收（单测，fake page/response）：命中/未命中、`eventsource` 命中、请求体/响应体、解析成功入库、解析失败 raw 保留、非 2xx 不产消息、active 状态（多 page 不互相覆盖）、重复 attach 不重复、crash 清理、manual 模式不采集、背压丢最旧。

#### M2.7 接入生命周期

- `browserSessionManager.ts`：
  - `onContextCreated(fn)`：注册后若已有 context 立即回调；记录 listener；context 创建/崩溃重建成功时广播；广播与 `ensureContext` 的 `contextLaunchPromise` 同一临界区，避免并发重复创建。
  - `createDedicatedPage(provider)`（**M2.7 必须实现**，M3.3 web synthesis 硬依赖）：`ensureContext().newPage()`，不写入 `pages` map；调用方负责 close。
  - 保持现有函数签名与行为不变。
- `captureService.init`：注册 `onContextCreated(ctx => recorder.attach(ctx))`；`attach` 自身幂等（M2.6），因此重复广播安全；`dispose` 时 detach。
- `index.ts` 广播 `capture-event` 到 renderer；`will-quit` 顺序同 M1.7（先 captureService.dispose/flush，再 closeAll/closeDb）。

#### M2.8 集成测试

- `src/main/capture/__tests__/integration.test.ts`：
  - `node:http` 起本地服务器，提供 `/fixtures/chatgpt.sse`（`text/event-stream`）与页面 HTML；
  - Playwright `chromium.launch({headless:true})`，`page.goto` 后 `fetch` SSE；
  - recorder attach（fake registry 用真实 chatgpt adapter，url 用本地 host？adapter match host 会失败）。解决：registry 匹配层可注入 `hostOverride`（test only）或使用 `page.route` 把 `https://chatgpt.com/backend-api/conversation` 代理到本地 server。**采用 `page.route` 代理**，更真实；不访问真实 provider。
  - 断言：captures 1 行、provider_messages 1–2 条、turn 映射、幂等重复不增。
- 若本机无 Playwright 浏览器：记录 `INTEGRATION SKIPPED (browser missing)`，并保留 fake page 单测作为替代验证；不得静默跳过。

#### M2.9 评审与提交

跑 §0.2 → reviewer（R2，≤3 轮）→ 更新计划 → commit `feat(capture): record wire responses and normalize messages` → push。

---

### M3：Phase 3 —— 综述 MVP

#### M3.1 Adapter page resolver 重构（S0）

文件：六个 `*Adapter.ts`、`orchestrator.ts`。

```ts
export function createChatGPTAdapter(getPageFn: () => Page = () => getPage('chatgpt')): LlmAdapter
```

- 六家同模式；默认参数保持现行为；`adapterFactories` 不变。
- 测试：`adapterFactories.chatgpt()` 仍返回 provider `chatgpt`；注入 resolver 后 adapter 使用注入 page（可用 fake page 仅验证工厂不抛错/不提前调用 getPage）。

#### M3.2 Prompt builder

文件：`src/main/synthesis/prompt.ts`。

```ts
export function estimateTokens(text: string): number            // ceil(chars/3)
export function seededShuffle<T>(items: T[], seed: number): T[]
export function labelSources(messages: ProviderMessageView[], seed: number, anonymize: boolean): LabeledSource[]
export function buildSynthesisPrompt(input: { question: string; sources: LabeledSource[]; mode: SynthesisMode }): string
export function buildMapPrompt(source: LabeledSource): string
export function parseSynthesisOutput(markdown: string): SynthesisOutput
export function computeCitationCoverage(finalAnswer: string, labels: string[]): number
```

- 匿名化：默认 A–F，按 seed 洗牌；`anonymize=false` 时标签使用**真实 provider 显示名**（仍由 seed 决定顺序），prompt 中 `[A]` 变成 `[Claude]` 这类标签；`parseSynthesisOutput`/`citationCoverage` 按「本次实际标签集合」匹配，不硬编码 `[A-F]`。若出现标签重复（同一 provider 多个来源），追加 `-1/-2` 后缀保证唯一。
- prompt 模板严格用设计附录 A；`mode` 追加约束：
  - `concise`：更短、最多 5 条共识；
  - `critical`：显式列出证据薄弱点；
  - `balanced`：默认。
- `parseSynthesisOutput`：按 `## 1. 共识` / `## 共识` / `## 2. 分歧` 等中英文标题解析；解析失败 → 全部塞 `rawMarkdown`，各段空，UI 显示原文。
- `citationCoverage`：按段落（空行切分）统计含本次标签（如 `[A]`…`[F]` 或 `[Claude]`）的段落比例；标签集合由参数传入。
- 长上下文：`selectStrategy(totalTokens, maxInputTokens)` 返回 `single_pass`（≤0.6×max）或 `map_reduce`。

验收单测：确定性洗牌、匿名标签唯一、`anonymize=false` 标签与覆盖率、token 边界（中英混合/空串）、模板包含问题与每份回答、模式差异、五段解析、citationCoverage、map_reduce 阈值。

#### M3.3 Synthesis service + executors

文件：`src/main/synthesis/service.ts`、`executors/web.ts`、`executors/local.ts`、`executors/api.ts`。

- `runSynthesis(input)`：
  1. 校验 conversation/turn；
  2. 选源：该 turn assistant 消息、内容非空；`messageIds` 过滤；按 content hash 去重（保留更长）；同一 provider 只取最新一条；少于 1 条报 `NO_SOURCES`（UI 提示样本少）；
  3. 生成 seed（`crypto.randomInt`），`labelSources`，存 `sources_json = { seed, sources:[{label,messageId,provider,threadUrl,charCount}] }`；
  4. 估 token 选 strategy；map_reduce 时先对每份回答调 `buildMapPrompt` 执行器，得到摘要后再合成；
  5. insert run（pending）→ update running → 执行 → 解析输出 → update completed（`output`/`original_output`/`completed_at`）+ replaceSources；
  6. 失败 → update failed + error + emit；
  7. emit `synthesis-event`。
- `local`：Node `fetch` POST `settings.synthesis.localEndpoint + '/api/chat'`，body `{model, messages:[{role:'user',content:prompt}], stream:false}`；超时 120s；校验 `message.content`。
- `web`：`createDedicatedPage(synthesizerProvider)` → 注入 page 的 adapter → `ensureReady` → `navigateToNewChat` → `sendPrompt` → `waitForCompletion(600s)` → `extractLatestResponse`；用 `acquireProviderLock` 串行化；完成后 `settings.synthesis.keepSynthesisTab ? 保留 : close`；失败回退到 `extractLatestResponse`（若 wait 超时但已有文本）。
  - **MVP web 合成只允许 `chatgpt` / `claude` / `gemini`**（与设计 §9.4 默认一致）。Moonshot 的 `extractLatestResponse` 会点网页 Copy 按钮、依赖系统剪贴板（设计 §1.2.4），让它在后台执行会干扰用户复制；DeepSeek/Z.AI 同理未验证。UI 的下拉只列这三家；服务端也做白名单校验，非法 provider 返回 `UNSUPPORTED_SYNTHESIZER`。
  - adapter 的输入路径统一走 `pasteText()`（已用 `withClipboardLock`），不要再手写 `clipboard.writeText`。
  - **provider lock 代价**：web synthesis 会持有该 provider 的锁最长 600s，期间用户从 Chorus 向同一 provider 发送消息会排队等待；这是为避免专用 tab 与用户 tab 并发操作的接受代价，UI 需提示「合成中，该 provider 暂不可发送」。
  - 说明：MVP 直接使用 adapter 返回文本，不再做 promptHash 匹配；recorder 仍会旁路记录原始捕获，满足可追溯。DOM 脆弱性因此仍存在：web 合成失败时状态为 failed 并保留 error，用户可以切 local 重跑，不静默成功。
- `api`：MVP 返回 `NOT_IMPLEMENTED` 并置 failed（Phase 5 扩展），UI 置灰。
- 编辑：`updateSynthesisOutput(id, output)` 写 `output`、`edited_at`，保留 `original_output`。

验收单测：本地 executor 用本地 http server（成功/超时/畸形 JSON）；service 用 fake executor（单轮、map_reduce、失败状态、去重、错误码）；prompt 落库与 sources 映射。

#### M3.4 Synthesis IPC + UI

文件：`index.ts`、`preload/index.ts`、`SynthesisPanel.tsx`、`CaptureBoard.tsx`、`App.tsx`、CSS、i18n。

- CaptureBoard 底部「Synthesize」按钮（该 turn 有 ≥1 条来源时可用），打开 `SynthesisPanel`。
- Panel：
  - 头部：问题、来源覆盖率、executor 切换（web/local）、合成 provider、模式；
  - 生成中状态：building prompt / running / parsing（由 `synthesis-event` 驱动）；
  - 主体：五段可折叠；解析失败显示原始 markdown；
  - 来源 chips：点击 `capture-open-thread(provider, threadUrl)`；
  - 底部：Copy、Export Markdown（Blob 下载）、Regenerate、编辑保存；
  - 历史 run 下拉/列表（同 turn 多次）。
- i18n `synthesis.*`。

验收：有 GUI 时一轮 2+ 份回答生成综述，五段齐全，chips 可跳转，导出 md，重启后仍可读；无 GUI 时用 fake executor 的单测 + `npm run build` 验证。

#### M3.5 评审与提交

同 M1.9，提交信息 `feat(synthesis): add prompt builder, web/local executors and synthesis panel`。

---

### M4：Phase 4 —— 补齐与打磨（尽力完成，不阻塞 Phase 1–3 DoD）

- M4.1 DeepSeek adapter（SSE） + fixture；M4.2 Kimi/Moonshot adapter（SSE，至少兼容常见 `data: {...}` 增量）+ fixture；M4.3 Z.AI adapter（SSE/JSON，先做 JSON）；Gemini 仅热键（设计明确）。
- M4.4 `scripts/replay-captures.ts`：按 provider/since 读 captures、当前 parser 重解析、upsert、输出差异；提供 npm script（Electron ABI 下运行，见 §0）。
- M4.5 无引用提示、诊断（最近捕获状态/parser 版本）设置项、raw 保留策略 UI/清理按钮。
- M4.6 崩溃恢复：启动扫描 `captures.status='raw'` 重试解析。
- M4 结束后 reviewer（R4）→ commit `feat(capture): add remaining wire adapters and replay tooling`。

### M5：最终验收（不新增功能）

| 任务 | 内容 | 验收 |
| --- | --- | --- |
| M5.1 | 全量验证 | §0.2 四条命令全绿；`npm test` 全部通过；记录用例数 |
| M5.2 | 对照设计 §20 DoD 逐项勾选 | 每项给「通过/不适用/未完成+原因」，未完成项不得写成通过 |
| M5.3 | 最终评审 | 把汇总 diff、DoD、测试结果交 reviewer（≤3 轮）；BLOCK 按 §1 处理 |
| M5.4 | 收尾 | 更新本文件状态/日志、README 简短使用说明（热键/Board/综述）、最终 commit + push |

M5 以验收为主，但允许收尾修复：本轮增加了 synthesis shutdown guard、settings patch 白名单与 open-external scheme 校验，并补了对应测试。若 M5 发现缺陷，回到对应里程碑修复并重跑门禁。

---

## 4. 测试矩阵（最低要求）

| 模块 | 测试文件 | 关键断言 |
| --- | --- | --- |
| schema/migration | `db/__tests__/schema.test.ts` | 重复迁移、旧库升级、索引/默认值 |
| repos | `db/__tests__/captureRepo.test.ts`、`synthesisRepo.test.ts` | CRUD、幂等、去重、槽位 |
| SSE | `capture/__tests__/sse.test.ts` | 多行/注释/DONE/CRLF/无尾空行 |
| adapters | `capture/__tests__/chatgpt.test.ts`、`claude.test.ts`、`registry.test.ts` | 匹配分数、消息拼装、错误、fixtures |
| normalizer | `capture/__tests__/normalizer.test.ts` | Inbox、turn、幂等、结果同步 |
| store/recorder | `capture/__tests__/store.test.ts`、`recorder.test.ts` | 溢出、队列、失败保留、active |
| integration | `capture/__tests__/integration.test.ts` | 本地 SSE → raw → 消息（Playwright 可用时） |
| prompt | `synthesis/__tests__/prompt.test.ts` | 匿名、预算、模板、解析 |
| synthesis service | `synthesis/__tests__/service.test.ts`、`localExecutor.test.ts` | 单轮/map_reduce/失败/本地 HTTP |
| settings/manual | `settings/__tests__/store.test.ts`、`services/__tests__/manualCapture.test.ts` | 默认/合并/损坏回退、provider 识别 |

测试原则：不访问真实 provider；fixture 均为脱敏/合成数据；每个 fixture 配 `expected.json`；断言「解析失败时 raw 仍在」。

---

## 5. 里程碑状态

> 状态值：`TODO` / `IN_PROGRESS` / `BLOCKED` / `DONE`。更新时附日期、commit。

| 里程碑 | 内容 | 状态 | 评审 | 验证 | commit |
| --- | --- | --- | --- | --- | --- |
| M0 | 基线清零 | DONE（并入 M1 提交） | R0（计划）APPROVE（2 轮） | 4 命令全绿 | 并入 M1 |
| M1 | Phase 1 底座/热键/Board | DONE | R1 APPROVE（2 轮） | typecheck/test/build 全绿（98 用例） | 待填 |
| M2 | Phase 2 Recorder/2 adapters | DONE | R2 APPROVE（3 轮） | typecheck/test/build 全绿（133 用例，含 Playwright 集成） | 待填 |
| M3 | Phase 3 综述 MVP | DONE | R3 APPROVE（1 轮） | typecheck/test/build 全绿（173 用例） | f5e996d |
| M4 | Phase 4 补齐（尽力） | DONE | R4 APPROVE（2 轮） | typecheck/test/build + replay CLI 冒烟（189 用例） | 2336dd9 |
| M5 | 最终验收/DoD | DONE | R5 APPROVE（1 轮） | typecheck/test/build 全绿；DoD 报告已出；191 用例 | 939f968 |

## 6. 执行日志

> 每完成一个任务/里程碑追加一行：日期、任务、结果、验证命令、评审轮次、commit。

| 日期 | 任务 | 结果 | 验证 | 评审 | commit |
| --- | --- | --- | --- | --- | --- |
| 2026-11-29 | 计划 v1 | 已完成 | 文档审阅 | R0 第 1 轮：BLOCK（2 BLOCKER / 7 MAJOR / 11 MINOR） | — |
| 2026-11-29 | 计划 v2 | 已按 R0 修订：长 SSE body 超时 600s、DbLike 去 transaction、normalizer 前移 M1、active conversation IPC、message_key 加 role/turn、Board 旧结果回退、web 合成白名单、eventsource、attach 幂等、非 2xx 处理等 | R0 第 2 轮 APPROVE | — |
| 2026-11-29 | M0 | 基线清零：实际 11 个 tsc 错误（node 9 + web 2），全部修复；加 typecheck、node-sqlite 声明、reviews 目录 | typecheck 0 错；47 测试；build 通过 | R0 覆盖 | 并入 M1 |
| 2026-11-29 | M1 | 采集底座：schema/迁移、captureRepo/synthesisRepo、normalizer、CaptureStore、settings、热键/手动捕获、IPC、CaptureBoard；R1 后修复删除同步/溢出/active/parser_version 等，98 测试 | typecheck + test + build 全绿 | R1 第 1 轮 BLOCK → 第 2 轮 APPROVE | 109199c |
| 2026-11-29 | M2 | Recorder + ChatGPT/Claude SSE adapter + 归一化 + Playwright 集成；R2 修复 completed upsert、历史 GET 误匹配、Claude reparse 幻影 turn、背压 active 泄漏、prompt 竞态绑错 thread；133 测试 | typecheck + test + build 全绿 | R2 第 1/2 轮 BLOCK → 第 3 轮 APPROVE | c80bcea |
| 2026-11-30 | M3 | 综述 MVP：page resolver、prompt/匿名化、service、local/web executor、synthesis IPC、SynthesisPanel、synthesis tab 排除；R3 后补 selectSources 测试/锁提示/map-reduce tab/崩溃恢复/fenced heading；173 测试 | typecheck + test + build 全绿 | R3 第 1 轮 APPROVE | f5e996d |
| 2026-11-30 | M4 | DeepSeek/Kimi/Z.AI adapter、replay CLI、启动 raw 恢复；R4 修复元数据帧污染、伪造会话 id、dry-run 写库、CLI 安全、启动阻塞；189 测试 | typecheck + test + build + CLI 冒烟 | R4 第 1 轮 BLOCK → 第 2 轮 APPROVE | 2336dd9 |
| 2026-11-30 | M5 | DoD 报告、README 采集/综述说明、synthesis shutdown guard、settings 白名单、openExternal 校验；R5 最终评审 APPROVE；191 测试 | typecheck + test + build + replay CLI | R5 第 1 轮 APPROVE | 待填 |

## 7. 跨 Session 交接清单

接手时按顺序执行：

1. `pwd` 应为仓库根；`git status` 应干净（允许 `out/`、`tmp/` 忽略）。
2. 读设计文档 §8/§9/§11 + 本文件 §2/§3。
3. 看「里程碑状态」第一个非 DONE 项；看 `docs/reviews/` 最后一份记录（未解决的 BLOCKER）。
4. 跑 §0.2 四条验证命令，确认基线未坏；如坏先修再继续。
5. 从该里程碑第一个未勾选任务继续；**每完成一个可独立验证的单元就跑一次 `npm test`**。
6. 里程碑完成前：更新本文件状态/日志 → 发 reviewer（遵守 §1）→ 处理意见 → 全绿 → commit+push。
7. 不要擅自改设计中的表结构/IPC 契约；确需变更时先改本文件 §2 并在评审中说明理由。

## 8. 已知风险与规避

| 风险 | 规避 |
| --- | --- |
| provider payload 与 fixture 不符 | adapter 容错解析 + raw 保留 + M4 replay；fixture 标注来源/抓包日期 |
| SSE 在 `response.text()` 上等待过久 | 默认 600s 可配置超时；失败仍插 raw 并 emit error；不阻塞页面 |
| better-sqlite3 在 vitest 不可用 | DB 测试用 `node:sqlite` + `DbLike`，不 rebuild |
| Web synthesis 干扰用户 tab | 专用 page + provider lock；默认新 chat；可配置保留/关闭 |
| 综述上下文超限 | chars/3 估算 + 0.6 阈值 map-reduce + 显式截断标记 |
| 旧 UI 回归 | `provider_results` 同步 + 默认视图可切回 Answers + 现有 47 用例保持 |
| 评审阻塞进度 | 每任务 ≤3 轮，超限记录后继续；无响应重试 1 次后跳过 |
| Electron 手工冒烟缺失 | 每个里程碑写明可执行的手工步骤；自动化覆盖纯逻辑与本地集成 |
