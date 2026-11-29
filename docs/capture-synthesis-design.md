# Chorus 采集与综述架构设计（Dev Design）

| 项目 | 内容 |
| --- | --- |
| 状态 | Draft / Proposed |
| 分支 | `dev` |
| 日期 | 2026-11-29 |
| 范围 | 被动采集、本地归档、跨模型综述、Capture Board |
| 关联代码 | `src/main/services/browserSessionManager.ts`、`src/main/services/orchestrator.ts`、`src/main/db/schema.ts`、`src/main/index.ts` |

## 0. TL;DR

Chorus 的产品定位从「并排阅读器」调整为「采集器 + 综述器」：

1. **阅读和继续对话留在 Chorus 拉起的 Chromium 窗口里**。用户不需要在 Chorus 的 UI 里读长回答。
2. **采集以浏览器网络层为主**：旁路记录官网前端自己收到的 SSE / JSON / WebSocket 响应，不再从 DOM 猜回答。DOM 只保留为最后兜底。
3. **先存 raw，再解析**。每次抓到的原始响应先落库；解析器失败不丢数据，解析器升级后可以回放。
4. **手动热键是一等公民**：在 Chromium 里复制答案后按 `Cmd+Shift+9`，按当前 provider/thread 归档。它比任何自动提取都稳定，作为网络层未覆盖时的兜底。
5. **综述是独立的一步**：从一轮的 N 份回答中构建结构化 prompt，交给一个合成模型，产出「共识 / 分歧 / 独有洞见 / 综合回答 / 引用」。
6. **不引入 API Key 作为前置条件**。合成可以走官网会话、本地模型，或可选的官方 API。

第一阶段不追求六家全部自动采集。先用「热键 + raw 入库 + Capture Board」把数据链路做稳，再逐个 provider 接入 wire parser，最后做综述。

---

## 1. 背景与问题

### 1.1 当前实现

当前链路：

```
send-message-in-conversation
  → runAllProvidersStreaming
  → 每个 provider 的 adapter
  → navigateToNewChat / sendPrompt
  → waitForCompletion（stop button + 文本稳定）
  → 每 500ms 轮询 extractLatestResponse
  → completed 后写入 provider_results.content_text
```

主要文件：

- `src/main/services/orchestrator.ts`：编排、轮询、流式事件。
- `src/main/adapters/*Adapter.ts`：各站点 DOM 选择器、发送、等待、提取。
- `src/main/db/schema.ts`：`conversations`、`queries`、`provider_results` 等表。
- `src/main/services/browserSessionManager.ts`：共享 Playwright Chromium context。

### 1.2 为什么 DOM 提取不稳定

1. **全局 last 语义**：`querySelectorAll(selector)` 后取最后一个，弹窗、公告、lightbox 只要排在回答后面就会被当成回答。
2. **parent 升级**：Kimi 在匹配数大于 1 时可能返回 `parent.innerHTML`，parent 可能包含多轮对话。
3. **Copy 按钮歧义**：`svg[name="Copy"].last()` 可能点到代码块自带的 Copy，而不是整条回答的 Copy。
4. **轮询副作用**：Kimi 的 `getPhaseContent()` 每次都会走 `extractLatestResponse()`，后者会点 Copy；500ms 一次，既产生 toast，又和别的 adapter 抢系统剪贴板。
5. **空结果被当成成功**：最终提取失败被 catch 成空字符串，仍然发出 `completed`。
6. **完成判断依赖易碎信号**：stop button selector 漂移后，退化为文本稳定，可能在 thinking 阶段或工具调用间隙就判定完成。
7. **弹窗处理不完整**：Kimi 只在发送前 dismiss，Z.AI 没有 overlay 处理。

### 1.3 产品洞察

用户真实的工作流是：

1. 在 Chromium 里和多个模型对话、阅读。
2. 需要时继续追问、复制、对比。
3. 希望 Chorus 把各家的最终回答汇总成一份更好的答案。

因此 Chorus 不需要和 Chromium 抢「阅读」这一层。它应该做 Chromium 看不到的事：

- 把散落在六个官网会话里的回答**完整归档**；
- 保留**来源和可追溯性**；
- 用一轮的 N 份回答**合成**一份带引用的综述。

这比继续维护六套 DOM 选择器更符合投入产出比。

---

## 2. 目标与非目标

### 2.1 目标

- G1：在 Chorus 拉起的 Chromium 中，用户直接聊天也能被后台记录。
- G2：每条回答有稳定的本地归档，包含 provider、thread、turn、内容、来源、时间。
- G3：采集失败不丢数据；raw 可回放，parser 可升级。
- G4：支持手动热键捕获，覆盖网络层暂时不支持的 provider。
- G5：能对一轮的多份回答生成带引用的综述，并持久化。
- G6：现有「从 Chorus 发送」的流程不回归。
- G7：本地优先、隐私可控，不默认上传任何内容。

### 2.2 非目标

- N1：不在本阶段修复所有 DOM adapter；DOM 只作为兜底。
- N2：不实现自己的浏览器，不接管用户的 Chrome/Safari。
- N3：不做浏览器扩展；如果用户切到自己的 Chrome，另立项目。
- N4：不自动发布、分享或上传对话。
- N5：不绕过登录、付费墙、限流或反自动化机制。
- N6：不保证综述是「真理」；只提供可追溯的综合意见。

---

## 3. 关键决策

| ID | 决策 | 理由 | 状态 |
| --- | --- | --- | --- |
| D1 | 阅读留在 Chromium，Chorus UI 改为采集/综述工作台 | 长回答阅读体验 Chromium 更好；Chorus 不必重复造轮子 | Accepted |
| D2 | 网络层采集为主，DOM 为兜底 | 页面必须解析服务端数据；网络 payload 比渲染结果稳定 | Accepted |
| D3 | raw-first，解析后置 | 解析失败可回放；parser 升级能修复历史数据 | Accepted |
| D4 | 采集与发送解耦 | 用户直接在 Chromium 里聊也要能记录 | Accepted |
| D5 | 手动热键是一等公民 | 网络层不可能对六家 100% 覆盖；热键永远可用 | Accepted |
| D6 | 综述单模型 + 结构化 prompt + 引用 | 实现简单、质量可控、可追溯 | Accepted |
| D7 | 不强制 API Key | 保持「使用官网账号」的产品前提 | Accepted |
| D8 | 本阶段不新增 npm 依赖 | SSE/JSON/WS 解析可手写；减少安装和维护成本 | Proposed |
| D9 | 数据默认本地明文 + 可删除；加密作为后续项 | 先保证可用；隐私条款和保留策略先落地 | Proposed |

---

## 4. 用户流程

### 4.1 从 Chorus 发送

```
选择 providers → 输入问题 → 发送
  → Chorus 在 Chromium 中打开/复用 thread
  → 用户切到 Chromium 阅读
  → Recorder 旁路捕获每个 provider 的最终响应
  → Capture Board 显示 6 个槽位状态
```

Chorus 的 UI 不需要展示完整回答，只展示：

- provider 名称；
- 捕获状态（captured / manual / failed / unsupported）；
- 字符数、捕获时间、来源；
- 「打开原线程」「重新捕获」「手动粘贴」按钮。

### 4.2 直接在 Chromium 里聊

```
用户在某个 provider tab 新建对话 / 继续追问
  → Recorder 监听该 tab 的 response / websocket
  → 解析出 user/assistant 消息
  → 按 provider thread 映射到 conversation
  → 未知 thread 自动创建 Inbox conversation
```

这条流程不依赖 Chorus 的发送按钮，是「阅读在 Chromium」的核心。

### 4.3 手动捕获

```
用户选中/复制回答
  → Cmd+Shift+9
  → 读取 clipboard + 当前可见 provider tab 的 URL
  → 归档到当前 turn（或 last turn / Inbox）
  → 通知「已从 Kimi 捕获 3,214 字符」
```

### 4.4 生成综述

```
用户在 Capture Board 确认本轮来源
  → 点击 Synthesize
  → 选择合成模型 / 模式
  → Chorus 构建匿名化 prompt
  → 通过官网会话 / 本地模型 / API 执行
  → 结果写入 synthesis_runs，展示引用
```

### 4.5 失败恢复

- 网络响应没拿到 → raw 仍可能为空；提示使用热键。
- 解析失败 → raw 保留，状态 `parse_failed`；parser 更新后可回放。
- 登录过期 → `auth_required`，提示登录，不自动重试。
- 综述上下文超限 → 自动 map-reduce 或提示减少来源。

---

## 5. 总体架构

```
┌─────────────────────────────────────────────────────────────┐
│ Chorus Renderer                                             │
│  Capture Board  │  Synthesis Panel  │  History / Settings   │
└───────────────▲──────────────────────────────▲──────────────┘
                │ IPC events                   │ IPC invoke
┌───────────────┴──────────────────────────────┴──────────────┐
│ Main Process                                                │
│                                                             │
│  CaptureRecorder ──► CaptureStore ──► Normalizer            │
│        │                  │                │                 │
│        │                  ▼                ▼                 │
│        │             raw_captures   provider_messages       │
│        │                                      │              │
│  HotkeyCapture ───────────────────────────────┤              │
│                                               ▼              │
│                                        SynthesisService      │
│                                         │        │          │
│                                    WebExecutor  Local/API    │
│                                               │              │
│                                        synthesis_runs        │
└───────────────▲─────────────────────────────────────────────┘
                │ Playwright / CDP
┌───────────────┴─────────────────────────────────────────────┐
│ Shared Chromium Context                                     │
│  [ChatGPT] [Claude] [Gemini] [DeepSeek] [Kimi] [Z.AI]       │
└─────────────────────────────────────────────────────────────┘
```

### 5.1 组件职责

| 组件 | 职责 | 不负责 |
| --- | --- | --- |
| `CaptureRecorder` | 挂在 BrowserContext 上，监听 response/websocket/navigation，产出 raw capture | 业务语义、UI |
| `ProviderWireAdapter` | 判断 URL 是否匹配、解析 payload、拼装消息 | 打开页面、发送 prompt |
| `CaptureStore` | raw 落库、文件溢出、去重、保留策略 | 解析 |
| `Normalizer` | raw → provider_messages，映射 conversation/turn，幂等 upsert | 采集 |
| `HotkeyCapture` | 全局热键、剪贴板读取、当前 tab 识别 | 自动解析 |
| `SynthesisService` | 选源、构建 prompt、执行、存储、引用 | 采集 |
| `CaptureBoard` | 展示本轮六路状态、手动补采、重试 | 解析 |
| `SynthesisPanel` | 展示综述、引用、复制/导出/重跑 | 采集 |

### 5.2 生命周期

1. `app.whenReady()` 后初始化 DB、`CaptureStore`、`SynthesisService`。
2. `browserSessionManager` 创建 context 时回调 `CaptureRecorder.attach(context)`。
3. Recorder 对新 page 自动挂载监听；页面关闭时清理。
4. context 崩溃/重建时，`browserSessionManager` 发出 `context-created`，Recorder 重新 attach。
5. `will-quit` 时 detach、flush 队列、关闭 DB。

---

## 6. 采集层设计

### 6.1 挂载点

在 `browserSessionManager` 中增加生命周期钩子，而不是在 `orchestrator` 每次发送时挂：

```ts
// 伪代码
let context: BrowserContext | null = null
const contextListeners: Array<(ctx: BrowserContext) => void> = []

export function onContextCreated(fn: (ctx: BrowserContext) => void) {
  contextListeners.push(fn)
  if (context) fn(context)
}

async function ensureContext() {
  ...
  sharedContext = await chromium.launchPersistentContext(...)
  for (const fn of contextListeners) fn(sharedContext)
  return sharedContext
}
```

`CaptureRecorder.attach(context)` 内：

```ts
context.on('page', (page) => this.attachPage(page))
for (const page of context.pages()) this.attachPage(page)
```

`attachPage`：

- `page.on('response', (res) => this.enqueueResponse(page, res))`
- `page.on('websocket', (ws) => this.attachWebSocket(page, ws))`
- `page.on('framenavigated', () => this.updateThread(page))`
- `page.on('close', () => this.detachPage(page))`
- `page.on('crash', () => this.markPageCrashed(page))`

### 6.2 Endpoint 匹配

每个 provider 一个 `ProviderWireAdapter`：

```ts
export interface ProviderWireAdapter {
  provider: ProviderName
  /** 0 = 不匹配，1 = 确定匹配；用于同一 provider 多个候选 endpoint 的排序 */
  match(url: URL, contentType?: string): number
  parse(raw: RawCapture): WireParseResult
}
```

匹配原则：

- 先按 host 过滤（`chatgpt.com`、`claude.ai`、`gemini.google.com`、`chat.deepseek.com`、`kimi.com`、`chat.z.ai`）。
- 再按 path 关键字（`conversation`、`completion`、`chat`、`completions`）。
- 再按 `content-type`（`text/event-stream`、`application/json`）。
- 同一 provider 多个候选时，取 `match` 分数最高者；记录候选列表用于诊断。

不要用「所有 JSON 响应」这种过宽匹配，否则会把遥测、配置、用户信息都存进来。

### 6.3 响应体获取

优先级：

1. `response.text()`：请求结束后拿完整 body，适用于普通 JSON 和大多数 SSE。
2. CDP `Network.getResponseBody`：`response.text()` 失败时兜底。
3. CDP `Fetch.takeResponseBodyAsStream` + `IO.read`：超大/流式 body。
4. WebSocket：`page.on('websocket')` 的 `framereceived` 累积；按 adapter 的结束帧或静默窗口 finalize。

注意：

- 不在 `response` 回调里做重解析/DB 写入的同步阻塞；先入内存队列，异步消费。
- 对非 2xx 响应也保存 raw，但标记 `http_status`，不参与正常消息。
- 不保存 `Authorization`、`Cookie` 等请求头；只保存 URL、method、content-type、请求体（prompt）和响应体。
- 响应体超过阈值（默认 2MB）写文件，DB 存 `body_path` + `body_hash`。

### 6.4 消息拼装

不同 provider 的流格式不同，但抽象成统一事件：

```ts
type WireEvent =
  | { type: 'message_start'; messageId?: string; role?: string; conversationId?: string }
  | { type: 'text_delta'; messageId?: string; text: string }
  | { type: 'thinking_delta'; messageId?: string; text: string }
  | { type: 'message_stop'; messageId?: string }
  | { type: 'done' }
  | { type: 'error'; message: string }
```

Adapter 负责把原始 SSE/JSON/WS 转成 `WireEvent[]`，再拼装：

- 以 `messageId` 为 key 累积文本；
- 没有 `messageId` 时，用 `conversationId + role + 顺序` 生成临时 key；
- `thinking_delta` 与 `text_delta` 分开存，最终消息只取正文，thinking 另存 `thinking_text`；
- `done` 或 `message_stop` 后标记 `complete=true`；
- 若没有明确结束信号，用「至少收到一个 delta + 静默 3s」作为 fallback，并标记 `complete=false`。

### 6.5 Conversation / Turn 映射

现有 `conversation_provider_threads` 只存 `thread_url`。扩展：

- `provider_conversation_id TEXT`：从 payload 或 URL 提取的稳定 id。
- `last_seen_at TEXT`。

映射顺序：

1. 按 `provider + provider_conversation_id` 查。
2. 按 `provider + thread_url` 查。
3. 取当前 Chorus 活跃 conversation（如果 URL 匹配）。
4. 都找不到 → 创建 Inbox conversation：
   - `title = "[Captured] <provider> <date>"`；
   - `origin = 'captured'`；
   - UI 提供「合并到已有会话」。

Turn 映射：

- 从 payload 中取 user message / parent message id，按顺序生成 turn；
- 如果 payload 只有 assistant 消息，按「同一 thread 中上一条 user 消息」归组；
- 如果无法判断，创建 `queries` 记录，`prompt = '(captured)'`，并在 UI 标记「未识别问题」；
- `provider_messages.turn_id` 指向 `queries.id`。

### 6.6 完成判定

网络层不需要轮询 DOM。完成信号来自：

- SSE 的 `[DONE]`、`message_stop`、`response.completed` 等 provider 特定事件；
- WebSocket 的 done 帧；
- 请求 `requestfinished`；
- 若都没有：最后一个 delta 后静默 3s，且至少有一条 assistant 消息。

完成只影响「是否 finalize」，不影响 raw 已保存。

### 6.7 手动热键采集

注册：

```ts
globalShortcut.register('CommandOrControl+Shift+9', () => captureFromClipboard())
```

流程：

1. 读取 `clipboard.readText()`，为空则提示。
2. 在 `context.pages()` 中找 `document.visibilityState === 'visible'` 的 page；找不到则让用户选择 provider。
3. 从 URL 推断 provider / thread。
4. 找到该 thread 的最后一个 turn；找不到则创建 Inbox turn。
5. 写入 `provider_messages`，`capture_source='clipboard'`，`confidence=1.0`。
6. 发 `capture:event` 给 renderer，并显示系统通知/应用内 toast。

热键的优点是：不解析 DOM、不点按钮、不抢焦点，稳定性等于复制粘贴。

建议再加一个 **Capture Board 粘贴按钮**：用户可以在对应 provider 槽位点「粘贴」，从剪贴板填入，适合不想记热键的场景。

### 6.8 兜底顺序

```
wire capture
  → accessibility tree（可选）
  → DOM adapter（现有）
  → clipboard / manual
```

- **Accessibility tree**：CDP `Accessibility.getFullAXTree` 或 Playwright accessibility snapshot；比 CSS 选择器更抗改版，但丢失 markdown 结构，适合纯文本兜底。
- **DOM adapter**：保留现有实现，但只在 wire 失败时使用；不再扩大投入。
- **Clipboard**：永远可用。

---

## 7. Provider Wire Adapter

### 7.1 目录

```
src/main/capture/adapters/
  types.ts
  registry.ts
  chatgpt.ts
  claude.ts
  gemini.ts
  deepseek.ts
  kimi.ts
  zai.ts
```

### 7.2 Provider 矩阵

> 以下 endpoint / 格式需要在实现前用 DevTools 抓包确认，表内是候选，不是承诺。

| Provider | 候选传输 | 解析难度 | MVP 策略 |
| --- | --- | --- | --- |
| ChatGPT | SSE，JSON delta / patch | 中 | 第一优先 |
| Claude | SSE，event type + content_block_delta | 中 | 第一优先 |
| DeepSeek | SSE，JSON chunk | 中 | 第二优先 |
| Kimi | SSE（待确认） | 中 | 第二优先；热键兜底 |
| Z.AI | SSE / WebSocket（待确认） | 中高 | 第二优先；热键兜底 |
| Gemini | `batchexecute` RPC，数组格式 | 高 | 先只做热键/accessibility；wire 后置 |

### 7.3 SSE 解析

不要假设所有 SSE 都是 `data: {...}`。需要处理：

- 多行 `data:`；
- 注释行 `:`；
- `event:` 字段；
- `id:` 字段；
- `[DONE]`；
- 嵌套 JSON / JSON patch；
- 空行分隔。

建议先实现一个通用 `parseSse(body: string): SseEvent[]`，再由 provider adapter 解释每个 event 的 `data`。

### 7.4 WebSocket 解析

- 用 `ws.on('framereceived', frame => ...)` 累积；
- 记录 `framesent` 里的 prompt（如果可读）；
- provider adapter 判断帧类型；
- 结束信号可能是 `done`、`finish`、`message_stop`，也可能需要静默窗口；
- 对二进制帧先忽略或 base64 保存 raw，后续再解析。

### 7.5 Parser 版本与回放

- 每个 adapter 有 `PARSER_VERSION`（如 `chatgpt@1`）。
- `captures.parser_version` 记录解析时的版本。
- 新增 `npm run replay:captures -- --provider kimi --since 2026-11-01` 脚本：
  - 读取 raw captures；
  - 用当前 parser 重新解析；
  - upsert `provider_messages`；
  - 输出差异报告。
- 这样修 parser 不需要重新和模型聊天。

### 7.6 解析失败处理

- raw 一定保存；
- `captures.status='parse_failed'`；
- `error` 存最后一次异常；
- UI 显示「原始数据已保存，等待解析器更新」；
- 不影响热键兜底。

---

## 8. 数据模型

### 8.1 ER 关系

```
conversations 1─N queries 1─N provider_messages
     │                         │
     │                         └─N synthesis_sources
     │
     └─N conversation_provider_threads

captures 1─N provider_messages（capture_id）
synthesis_runs 1─N synthesis_sources
```

### 8.2 新增表

```sql
CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  url TEXT NOT NULL,
  method TEXT,
  content_type TEXT,
  http_status INTEGER,
  request_body TEXT,
  response_body TEXT,
  body_path TEXT,
  body_hash TEXT,
  captured_at TEXT NOT NULL,
  parser_version TEXT,
  status TEXT NOT NULL DEFAULT 'raw', -- raw | parsed | parse_failed | ignored
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_captures_provider_time
  ON captures(provider, captured_at);

CREATE TABLE IF NOT EXISTS provider_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  turn_id TEXT,
  provider TEXT NOT NULL,
  thread_id TEXT,
  thread_url TEXT,
  provider_message_id TEXT,
  message_key TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL, -- user | assistant | system | synthesis
  content_markdown TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  thinking_text TEXT,
  capture_id TEXT,
  capture_source TEXT NOT NULL, -- wire_sse | wire_ws | wire_json | clipboard | dom | accessibility | api
  confidence REAL NOT NULL DEFAULT 1.0,
  created_at TEXT,
  captured_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id),
  FOREIGN KEY (turn_id) REFERENCES queries(id),
  FOREIGN KEY (capture_id) REFERENCES captures(id)
);

CREATE INDEX IF NOT EXISTS idx_messages_turn
  ON provider_messages(turn_id, provider);

CREATE INDEX IF NOT EXISTS idx_messages_thread
  ON provider_messages(provider, thread_id);

CREATE TABLE IF NOT EXISTS synthesis_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  synthesizer_provider TEXT,
  synthesizer_model TEXT,
  strategy TEXT NOT NULL, -- single_pass | map_reduce
  prompt TEXT NOT NULL,
  output TEXT,
  original_output TEXT,
  sources_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | running | completed | failed
  error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  edited_at TEXT,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id),
  FOREIGN KEY (turn_id) REFERENCES queries(id)
);

CREATE TABLE IF NOT EXISTS synthesis_sources (
  synthesis_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  citation_label TEXT NOT NULL,
  PRIMARY KEY (synthesis_id, message_id),
  FOREIGN KEY (synthesis_id) REFERENCES synthesis_runs(id),
  FOREIGN KEY (message_id) REFERENCES provider_messages(id)
);
```

### 8.3 修改现有表

```sql
ALTER TABLE conversations ADD COLUMN origin TEXT NOT NULL DEFAULT 'chorus';
-- chorus | captured | synthesis

ALTER TABLE conversation_provider_threads
  ADD COLUMN provider_conversation_id TEXT;
ALTER TABLE conversation_provider_threads
  ADD COLUMN last_seen_at TEXT;

ALTER TABLE provider_results ADD COLUMN message_key TEXT;
ALTER TABLE provider_results ADD COLUMN capture_source TEXT;
ALTER TABLE provider_results ADD COLUMN capture_id TEXT;
ALTER TABLE provider_results ADD COLUMN extraction_meta_json TEXT;
```

迁移方式沿用 `src/main/db/schema.ts` 的 `pragma('table_info')` 检查模式。

### 8.4 幂等键

`message_key` 生成规则：

```ts
function messageKey(input: {
  provider: string
  threadId?: string
  providerMessageId?: string
  contentHash: string
}): string {
  if (input.providerMessageId) {
    return `${input.provider}:${input.threadId ?? '-'}:${input.providerMessageId}`
  }
  return `${input.provider}:${input.threadId ?? '-'}:${input.contentHash}`
}
```

同一 key 重复出现时：

- 内容相同：更新 `captured_at`，不新增；
- 内容不同：保留较长的内容，记录 `conflict` 日志（或写一条 `capture_conflicts` 表，后续再定）。

### 8.5 Raw 存储与保留

- `response_body` 小于 `2MB`：直接存 TEXT。
- 超过：写 `userData/captures/<yyyy-mm>/<hash>.txt`，DB 存 `body_path` + `body_hash`。
- 默认保留 raw 30 天，`provider_messages` 长期保留；可在设置中修改。
- 提供「删除本轮原始捕获」和「清空所有 raw」。
- 不记录 Cookie / Authorization / 完整请求头。

### 8.6 与现有 `provider_results` 的关系

- `provider_results` 继续服务旧 UI / 旧数据；新采集写入 `provider_messages`，并在 normalized 后同步一条 `provider_results`，保持现有阅读视图可用。
- 迁移期以 `provider_messages` 为准；后续 UI 全部切到新表后可冻结 `provider_results`。
- 不在本阶段删除旧表，避免破坏历史数据。

---

## 9. 综述设计

### 9.1 输入选择

- 以 `turn_id` 为单位，取该轮所有 `provider_messages`（role=assistant，content 非空）。
- 默认选全部；UI 允许勾选/取消。
- 来源覆盖率：`captured / selected`；低于 2 条时提示「样本太少，综述意义有限」。
- 去重：content hash 相同或高度相似的回答只保留一条，并记录被合并的来源。

### 9.2 Prompt 结构

完整模板见附录 A。核心约束：

1. 模型名匿名成 A–F，随机顺序；映射存 `synthesis_sources`。
2. 明确问题、每份回答的边界。
3. 要求输出固定五段：共识、分歧、独有洞见、综合回答、不确定点。
4. 综合回答逐段用 `[A]` 引用；禁止编造引用。
5. 无法确认时写「不确定」，不要补全。

### 9.3 匿名化与排序

```ts
type LabeledSource = { label: string; provider: ProviderName; messageId: string; text: string }

function labelSources(messages: ProviderMessage[]): LabeledSource[] {
  const labels = ['A', 'B', 'C', 'D', 'E', 'F']
  // 用 seed 随机排序，seed 存 synthesis_runs.sources_json
  return shuffle(messages, seed).map((m, i) => ({
    label: labels[i],
    provider: m.provider,
    messageId: m.id,
    text: m.contentMarkdown,
  }))
}
```

目的：降低合成模型偏袒自己回答的概率。如果用户不介意，也可以显示真实模型名。

### 9.4 执行方式

| 模式 | 稳定性 | 成本 | 实现 |
| --- | --- | --- | --- |
| `web`：官网会话 | 中 | 使用已有订阅 | 复用发送 + recorder 捕获 |
| `local`：Ollama / llama.cpp | 高 | 本地算力 | `fetch` 到本地 endpoint |
| `api`：官方 API（可选） | 最高 | 按 token 计费 | key 存 OS keychain |

MVP 先做 `web` + `local`，`api` 作为可选扩展。

#### Web 执行器

1. 选择合成 provider（默认：Claude / ChatGPT / Gemini 中上下文较长的）。
2. 创建一个**专用 synthesis tab**（`context.newPage()`），不要导航用户正在阅读的 provider tab。
3. 通过 clipboard 粘贴 prompt。
4. 生成 `promptHash`，注册 `SynthesisCaptureSession`。
5. Recorder 在请求体/响应体中匹配 `promptHash`，等待完成。
6. 若超时，回退到现有 adapter 的 `extractLatestResponse()`。
7. 写入 `synthesis_runs`；synthesis tab 可以保留给用户阅读，或按设置自动关闭。

注意：合成 prompt 可能很长，官网输入框/接口可能有限制；超长时走 map-reduce。

**需要的一次重构**：现有 adapter 工厂通过 `getPage(provider)` 拿全局 tab，无法绑定专用 synthesis tab。需要把适配器改成可注入 page resolver：

```ts
type AdapterFactory = (getPage?: () => Page) => LlmAdapter

export function createChatGPTAdapter(getPageFn: () => Page = () => getPage('chatgpt')): LlmAdapter
```

六个 adapter 都按这个模式改；默认行为不变，Web synthesis 传入专用 page。这个重构同时为未来的多 tab/多账号留出空间。

#### Local 执行器

```
POST http://127.0.0.1:11434/api/chat
{ model, messages: [{ role: 'user', content: prompt }], stream: false }
```

- endpoint 和 model 可配置；
- 不引入 npm 依赖，直接用 Node `fetch`；
- 超时和错误映射到 `synthesis_runs.status='failed'`。

#### API 执行器（可选）

- key 用 Electron `safeStorage` 加密后存本地；
- 不做多 key 管理，MVP 只支持一个；
- 不在日志中打印 key。

### 9.5 长上下文策略

- 估算 token：中英混合按 `chars / 3` 粗略估算，实际值可配置。
- 单轮输入 < `maxInputTokens * 0.6`：单轮合成。
- 超过：map-reduce：
  1. 对每份回答生成「关键主张 + 独有洞见 + 引用标签」摘要；
  2. 对摘要做第二轮综合；
  3. 保留原始 message 引用。
- 若单份回答超过预算，先截断并标记 `truncated`，在 prompt 中说明。

### 9.6 输出与引用

```ts
type SynthesisOutput = {
  consensus: string
  disagreements: string
  uniqueInsights: string
  finalAnswer: string
  uncertainties: string
  citationCoverage: number
}
```

- Web/local 返回 markdown 时，按标题解析成上述字段；解析失败则整段存入 `output` 并在 UI 显示原文。
- `[A]` → `synthesis_sources` → `provider_messages` → 原始 thread URL。
- UI 显示「来源」chips，点击用 `shell.openExternal` 或 Chromium `page.goto` 打开。
- 允许用户编辑综述：编辑后的版本写回 `synthesis_runs.output`，首次生成的内容保留在 `original_output`，并记录 `edited_at`。

### 9.7 质量检查（MVP 可选）

- 引用覆盖率：统计综合回答中带 `[A-F]` 的段落比例。
- 无引用结论：列出没有引用的句子，提示用户复核。
- 分歧为空：如果 prompt 要求找分歧但输出为空，提示可能过度合并。
- 第二遍 verifier：用另一个模型检查「是否有无依据的断言」；不在 MVP，后续加。

---

## 10. UX 设计

### 10.1 Capture Board

当前 `TabbedResults` 是「读回答」的 UI；新增一个 `CaptureBoard` 作为默认视图，`TabbedResults` 保留为可选。

槽位状态：

| 状态 | 含义 | UI |
| --- | --- | --- |
| `waiting` | 还没开始 | 灰点 |
| `capturing` | 正在等网络/解析 | 蓝点 + 动画 |
| `captured` | 已自动捕获 | 绿点 + 字符数 + 来源 |
| `manual` | 热键/粘贴捕获 | 黄绿点 + 「手动」 |
| `parse_failed` | raw 有，解析失败 | 橙点 + 「等待解析器」 |
| `missing` | 无数据 | 红点 + 「粘贴/打开线程」 |

每个槽位操作：

- `Open thread`：聚焦 Chromium 对应 tab。
- `Capture from clipboard`：把当前剪贴板内容写入该槽位。
- `Recapture`：重新跑 wire parser（不重新发 prompt）。
- `Delete`：删除该条捕获。

### 10.2 Synthesis Panel

- 顶部：本轮问题、来源覆盖率、合成模型选择、模式选择。
- 主体：共识 / 分歧 / 独有洞见 / 综合回答 / 不确定点，可折叠。
- 底部：来源 chips、Copy、Export Markdown、Regenerate。
- 生成中显示进度（building prompt / running / parsing）。

### 10.3 快捷键

| 快捷键 | 行为 |
| --- | --- |
| `Cmd+Shift+9` | 从剪贴板捕获到当前 turn（可配置，避免占用 `Cmd+Shift+S` 的“另存为”） |
| `Cmd+Shift+Enter` | 对当前 turn 生成综述（可选） |
| `Cmd+Enter` | 保留原有发送 |

全局快捷键只在 Chorus 运行时注册；退出时 `globalShortcut.unregisterAll()`。

### 10.4 设置

- 采集模式：`auto + manual` / `manual only`。
- raw 保留天数（默认 30）。
- 默认合成模型 / 模式。
- 本地模型 endpoint / model。
- 是否匿名化来源。
- 数据管理：导出、删除本轮、清空 raw。
- 诊断：显示最近捕获状态、parser 版本。

---

## 11. IPC / API 契约

### 11.1 Renderer → Main

```ts
// captures
captureListTurn(turnId: string): Promise<CaptureTurnView>
captureManual(input: { turnId?: string; provider?: ProviderName; text: string }): Promise<...>
captureRecapture(captureId: string): Promise<...>
captureDelete(captureId: string): Promise<...>

// synthesis
synthesisRun(input: {
  conversationId: string
  turnId: string
  messageIds?: string[]
  executor: 'web' | 'local' | 'api'
  synthesizerProvider?: ProviderName
  model?: string
  mode: 'balanced' | 'concise' | 'critical'
}): Promise<{ synthesisId: string }>
synthesisGet(id: string): Promise<SynthesisRunView>
synthesisList(conversationId: string): Promise<SynthesisRunView[]>

// settings
settingsGet(): Promise<Settings>
settingsSet(patch: Partial<Settings>): Promise<Settings>
```

### 11.2 Main → Renderer

```ts
'capture-event':
  | { type: 'message'; message: ProviderMessageView }
  | { type: 'status'; turnId: string; provider: ProviderName; status: CaptureStatus }
  | { type: 'error'; turnId: string; provider: ProviderName; error: string }

'synthesis-event':
  | { type: 'status'; synthesisId: string; status: SynthesisStatus }
  | { type: 'completed'; synthesisId: string; output: SynthesisOutput }
  | { type: 'error'; synthesisId: string; error: string }
```

### 11.3 Preload

在 `src/preload/index.ts` 增加对应 wrapper；保持现有 `contextBridge` 风格，不暴露 Node API。

---

## 12. 错误处理

| 错误 | 触发 | 行为 |
| --- | --- | --- |
| `AUTH_REQUIRED` | 页面跳转登录/密码框 | 槽位显示「请登录」，不自动重试 |
| `RATE_LIMITED` | 429 / 页面提示 | 标记失败，提示稍后重试；保留 raw |
| `PARSE_FAILED` | adapter 抛错 | raw 保留，状态 `parse_failed`，可回放 |
| `NO_BODY` | response.text 失败 | 尝试 CDP；仍失败则提示热键 |
| `UNKNOWN_THREAD` | 找不到 conversation | 创建 Inbox，不阻塞 |
| `DUPLICATE_MESSAGE` | message_key 已存在 | 更新 captured_at，不重复插入 |
| `SYNTHESIS_CONTEXT_OVERFLOW` | token 超限 | 自动 map-reduce 或提示减少来源 |
| `SYNTHESIS_PROVIDER_FAILED` | 合成模型失败 | 标记 failed，允许换模型重跑 |
| `CLIPBOARD_EMPTY` | 热键时剪贴板为空 | toast 提示，不写库 |
| `PAGE_CRASHED` | tab 崩溃 | 清理 page 监听，提示重开；不阻塞其他 provider |

所有错误都写入 `captures.error` 或 `synthesis_runs.error`，并通过事件推给 UI。

---

## 13. 隐私、安全与 ToS

1. **本地优先**：raw、消息、综述都存本机；默认不上传。
2. **不存凭证**：不记录 Cookie、Authorization、密码；登录仍由官网页面完成。
3. **数据最小化**：只保存 URL、content-type、请求体（prompt）和响应体；不保存完整 headers。
4. **可删除**：按轮、按 provider、按时间删除；设置里提供「清空 raw」。
5. **保留策略**：raw 默认 30 天；用户可改。
6. **加密**：MVP 依赖 macOS FileVault；后续可评估 SQLCipher 或对 raw 文件加密。
7. **ToS**：自动化操作官网、旁路记录响应可能触及条款；定位为个人本地使用，不做批量抓取/转售。
8. **合成数据流**：走官网会话时，内容会发给该 provider（与用户手动粘贴一致）；走本地模型则不出本机；走 API 则按 API 条款。

---

## 14. 性能与可靠性

- **不阻塞页面**：recorder 回调只做入队；解析/DB 写在串行 worker/队列中。
- **背压**：队列上限（如 100 条），超过丢弃最旧 raw 并记日志；不阻塞浏览器。
- **批量写**：Normalizer 每 200ms 或每 10 条批量事务写入。
- **WAL 已开启**：`db.ts` 已有 `journal_mode=WAL`；补充 `busy_timeout=5000`。
- **大 body**：>2MB 写文件；避免 SQLite 单行过大。
- **崩溃恢复**：启动时扫描 `captures.status='raw'` 的未解析记录，重试解析。
- **内存**：WS 长连接按 thread 缓冲，完成/关闭后释放；设置单 thread 上限。
- **日志**：结构化 JSONL，按天轮转；不记录正文，只记录长度/hash/URL。

---

## 15. 测试策略

### 15.1 Fixtures

目录：

```
src/main/capture/__tests__/fixtures/
  chatgpt/
    simple.sse.txt
    patch.sse.txt
  claude/
    simple.sse.txt
  deepseek/
    simple.sse.txt
  kimi/
    with-code-block.sse.txt
  zai/
    thinking-then-answer.sse.txt
  gemini/
    batchexecute.json.txt
```

要求：

- 来自真实抓包，去除用户隐私；
- 覆盖：普通回答、代码块、公式、thinking、工具调用、错误、截断；
- 每个 fixture 配 `expected.json`（消息数、角色、关键片段、conversation id）。

### 15.2 单元测试

- `parseSse()`：多行 data、注释、`[DONE]`、空行。
- `parseWebSocketFrames()`：文本/二进制、done 帧。
- adapter：URL 匹配、事件映射、消息拼装、完成判定。
- `messageKey()`：有/无 providerMessageId、重复内容。
- `Normalizer`：conversation/turn 映射、Inbox 创建、幂等。
- `buildSynthesisPrompt()`：匿名化、随机顺序、token 预算、引用标签。
- `estimateTokens()`：中英混合边界。

### 15.3 集成测试

- 本地 `http.createServer` 模拟 SSE/JSON/WS。
- Playwright 打开本地 fixture page，触发请求。
- 断言：raw 入库、normalized 消息、幂等、事件推送。
- 不访问真实 provider，CI 可跑。

### 15.4 手动冒烟

- 登录六个 provider。
- 从 Chorus 发送一轮，检查 6 个槽位。
- 直接在 Chromium 新建对话，检查自动归档。
- 热键捕获一条，检查字符数/来源。
- 生成综述，检查引用可点击。
- 退出/重开，检查数据持久化。

### 15.5 混沌场景

- SSE 截断/重连；
- 重复帧/乱序帧；
- 2MB+ body；
- 弹窗遮挡（验证不影响 wire）；
- 页面崩溃/刷新；
- 同一 thread 多轮快速切换；
- 六个 tab 同时流式。

---

## 16. 落地计划

### Phase 0：设计（本文件）

- 产出：`docs/capture-synthesis-design.md`。
- 验收：评审通过；分支 `dev` 建立。

### Phase 1：采集底座 + 热键（2–3 天）

- C1：DB schema + repositories（`captures`、`provider_messages`、`synthesis_*`）。
- C2：`HotkeyCapture` + 当前可见 tab 识别 + 剪贴板写入。
- C3：`CaptureBoard` 六槽位 + 手动粘贴/打开线程。
- 验收：不动 DOM adapter，也能通过热键把六家回答归档；数据重启不丢。

### Phase 2：Recorder + 两个 wire adapter（5–7 天）

- C4：`CaptureRecorder` 挂到 context/page；raw 入库；队列/背压。
- C5：ChatGPT、Claude wire adapter + fixtures + 单测。
- C6：Conversation/Turn 映射 + Inbox；`capture:event` 推送。
- 验收：在 Chromium 直接聊天也能自动归档；切换/刷新/重开不丢；解析失败 raw 仍在。

### Phase 3：综述 MVP（3–5 天）

- S0：adapter 工厂支持注入 page resolver，Web synthesis 使用专用 tab，不打断用户阅读。
- S1：`buildSynthesisPrompt` + 匿名化 + token 预算。
- S2：`SynthesisService` + Web/Local executor；存储与引用。
- S3：`SynthesisPanel` + 复制/导出/重跑。
- 验收：一轮 6 份回答能生成带 `[A-F]` 引用的综述；结果持久化；可导出 Markdown。

### Phase 4：补齐与打磨（5–7 天）

- 剩余 provider wire adapter（DeepSeek/Kimi/Z.AI；Gemini 先热键）。
- map-reduce、无引用提示、parser 回放脚本。
- 指标、诊断页、保留策略、错误提示。
- 验收：六家至少五家自动/半自动；Capture Board 覆盖率可见；回归测试通过。

### Phase 5：可选

- 自己的 Chrome 的扩展（MV3）。
- API executor。
- 第二遍 verifier / 综述质量评分。

### 任务清单

| ID | 任务 | 文件 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| C1 | schema + repos | `src/main/db/schema.ts`, `captureRepo.ts`, `synthesisRepo.ts` | — | 迁移可重复执行 |
| C2 | 热键捕获 | `src/main/hotkeys.ts` | C1 | 六家均可手动归档 |
| C3 | Capture Board | `CaptureBoard.tsx`, `App.tsx` | C1/C2 | 六槽位状态正确 |
| C4 | Recorder | `capture/recorder.ts` | C1 | 原始响应可入库 |
| C5 | ChatGPT/Claude parser | `capture/adapters/*` | C4 | fixtures 单测通过 |
| C6 | 映射/Inbox/事件 | `capture/normalizer.ts` | C4/C5 | 直接聊天可归档 |
| S0 | adapter page resolver | `src/main/adapters/*` | C5 | 默认行为不变；可绑定专用 tab |
| S1 | prompt builder | `synthesis/prompt.ts` | C1 | 匿名化/预算单测 |
| S2 | synthesis service | `synthesis/service.ts`, `executors/*` | S0/S1 | Web/Local 可跑 |
| S3 | synthesis UI | `SynthesisPanel.tsx` | S2 | 引用可跳转 |
| T1 | fixtures | `capture/__tests__/fixtures` | C5 | 覆盖主要格式 |
| T2 | 集成测试 | `capture/__tests__` | C4 | 本地 SSE 测试通过 |

---

## 17. 指标

| 指标 | 目标 |
| --- | --- |
| 本轮捕获覆盖率 | ≥ 5/6（自动 + 手动） |
| wire parse 成功率 | ≥ 95%（已支持 provider） |
| 重复消息率 | < 1% |
| 空消息入库 | 0 |
| 解析失败但 raw 丢失 | 0 |
| 热键捕获耗时 | < 200ms |
| 综述生成 p95 | < 60s（视模型） |
| 引用覆盖率 | ≥ 80% 段落带引用 |
| 综述失败可重试率 | 100% |

指标本地记录，不上传。

---

## 18. 风险与开放问题

### 风险

1. **Provider payload 格式变化**：raw 回放 + fixtures 降低修复成本，但不能消除维护。
2. **加密/protobuf payload**：部分 provider 可能拿不到明文；需要 fallback。
3. **反自动化/风控**：频繁请求、异常行为可能触发验证码；不做绕过。
4. **ToS**：旁路记录与自动化可能违规；个人本地使用，明确风险。
5. **隐私**：raw 含敏感对话；保留策略、删除、加密要跟上。
6. **综述偏见**：合成模型可能偏爱自己的回答；匿名化 + 随机顺序 + 引用。
7. **上下文限制**：长回答需要 map-reduce；截断要显式标记。
8. **大 body 存储**：文件溢出/清理策略要测试。

### 开放问题

- Q1：六个 provider 的实际 endpoint / 流格式分别是什么？需要逐家抓包确认。
- Q2：Gemini 的 `batchexecute` 是否值得做 wire parser，还是长期依赖热键/accessibility？
- Q3：综述默认用哪个模型？是否允许用户选择「面板外」的模型？
- Q4：raw 默认保留 30 天是否合适？是否需要一键「只存规范化文本」？
- Q5：是否需要在 MVP 就做 SQLCipher/文件加密？
- Q6：直接聊天产生的未知会话，自动创建 Inbox 还是静默丢弃？
- Q7：是否支持多账号/多 profile？当前共享 profile 可能不够。
- Q8：是否要把综述结果写回 Chromium 的一个新 tab，方便用户继续在浏览器里读？

---

## 19. 文件级实现地图

### 新增

```
docs/capture-synthesis-design.md
src/main/capture/recorder.ts
src/main/capture/store.ts
src/main/capture/normalizer.ts
src/main/capture/registry.ts
src/main/capture/adapters/types.ts
src/main/capture/adapters/sse.ts
src/main/capture/adapters/chatgpt.ts
src/main/capture/adapters/claude.ts
src/main/capture/adapters/deepseek.ts
src/main/capture/adapters/kimi.ts
src/main/capture/adapters/zai.ts
src/main/capture/adapters/gemini.ts
src/main/hotkeys.ts
src/main/synthesis/service.ts
src/main/synthesis/prompt.ts
src/main/synthesis/executors/web.ts
src/main/synthesis/executors/local.ts
src/main/synthesis/executors/api.ts
src/main/db/captureRepo.ts
src/main/db/synthesisRepo.ts
src/main/types/capture.ts
src/main/types/synthesis.ts
src/renderer/components/CaptureBoard.tsx
src/renderer/components/SynthesisPanel.tsx
src/renderer/hooks/useCaptureEvents.ts
src/main/capture/__tests__/...
```

### 修改

```
src/main/services/browserSessionManager.ts  // context 生命周期钩子
src/main/db/schema.ts                       // 新表/迁移
src/main/db/db.ts                           // busy_timeout
src/main/index.ts                           // 初始化 recorder/hotkeys/synthesis，注册 IPC
src/preload/index.ts                        // 新 API
src/renderer/App.tsx                        // Capture Board / Synthesis Panel 切换
src/renderer/i18n/translations.ts           // 新文案
src/main/types/provider.ts                  // 如需扩展状态
package.json                                // 可选脚本 replay:captures
```

### 复用

- `browserSessionManager` 的 shared context / per-provider lock。
- `adapterFactories` 的发送能力（Web synthesis 复用）。
- `provider_results` 旧表与旧 UI（兼容期）。
- `MarkdownRenderer` 展示综述。
- `HistoryList` 的会话选择。

---

## 附录 A：综述 Prompt 模板

```text
你是一名严谨的综合分析师。下面是同一个问题在多个 AI 模型上的回答，已匿名标注为 A–F，顺序随机。

问题：
{{question}}

回答 A：
{{answerA}}

回答 B：
{{answerB}}

...（最多 F）

请完成以下任务，并使用 Markdown 输出：

## 1. 共识
列出多数回答一致的关键结论。每条后用 [A]、[B] 标注来源。

## 2. 分歧
列出回答之间明显冲突的点，说明各方立场和依据。没有分歧时写“无明显分歧”。

## 3. 各模型独有洞见
只列出仅由一个回答提出、但值得保留的有效观点。标注来源。

## 4. 综合回答
写一份融合上述优点的最终回答。要求：
- 结构清晰，先结论后论据；
- 每个关键论断后用 [A]–[F] 标注来源；
- 不要简单拼接，要合并重复、消解冲突；
- 不要引入原始回答中不存在的事实；
- 无法确认的内容明确标注“不确定”。

## 5. 不确定与待验证
列出仍需查证的事实、假设或分歧。

约束：
- 不要编造引用；
- 不要因为某个回答更长就认为它更正确；
- 如果来源不足以支持结论，直接说明。
```

## 附录 B：Provider 抓包检查清单

对每个 provider 执行：

1. 打开 DevTools → Network，筛选 `Fetch/XHR` 和 `WS`。
2. 发送一条短 prompt，等待完成。
3. 记录：
   - 请求 URL / method / content-type；
   - 响应 content-type；
   - 是否 SSE（`text/event-stream`）；
   - 首帧、delta 帧、结束帧的样例；
   - 是否包含 conversation id / message id；
   - 是否一次返回全量还是增量；
   - 是否有 WebSocket；帧格式是文本还是二进制。
4. 复制原始流到 fixture，去除个人信息。
5. 更新 `docs/capture-synthesis-design.md` 的 provider 矩阵。
6. 实现 adapter，跑 fixture 单测。
7. 在真实页面做一次手动冒烟，确认不破坏页面。

## 附录 C：现有代码观察

- `db.ts` 已启用 WAL，补充 `busy_timeout` 即可。
- `schema.ts` 已有 `pragma('table_info')` 迁移模式，新增列照此实现。
- `browserSessionManager` 的 context 是共享的，Recorder 只需 attach 一次；注意浏览器崩溃重建时重新 attach。
- `orchestrator` 的 DOM 轮询可以保留给旧流程，但新采集链路不依赖它。
- `preload` 使用 `contextBridge`，新增 API 保持同样的 invoke 风格。
- `ProviderCard` / `TabbedResults` 可保留为「详细阅读」可选视图；默认视图切到 `CaptureBoard`。

---

## 20. Definition of Done（Phase 1–3）

- [ ] `dev` 分支包含本设计文档。
- [ ] 热键可在六家 provider 上把剪贴板内容归档到当前 turn。
- [ ] Capture Board 能显示六槽位状态、字符数、来源、打开线程。
- [ ] Recorder 能捕获至少两家（ChatGPT/Claude）的直接聊天响应。
- [ ] raw 落库，解析失败不丢；重复消息幂等。
- [ ] 综述可基于一轮 N 份回答生成，带 `[A-F]` 引用并持久化。
- [ ] 综述可复制/导出 Markdown。
- [ ] 单元测试 + 本地集成测试通过。
- [ ] 现有「从 Chorus 发送」流程不回归。
