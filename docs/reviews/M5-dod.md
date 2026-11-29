# M5 — Definition of Done 核验（Phase 1–3）与最终状态

日期：2026-11-30
分支：`dev`
基线：`9cd80c1` → M1 `109199c` → M2 `c80bcea` → M3 `f5e996d` → M4 `2336dd9`
验证环境：macOS，Node 24（vitest）/ Electron 33 Node 20（better-sqlite3 ABI）；headless，无 GUI 交互能力。

## 自动化验证结果

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（node + web 两套 tsconfig，0 错误） |
| `npm test` | 23 个文件 / 191 个用例通过（含真实 headless Chromium 集成） |
| `npm run build` | 通过（main/preload/renderer） |
| `npm run replay:captures -- --help` | 通过 |
| replay 临时 DB 冒烟（Electron ABI） | 通过：首次 `inserted=2`，第二次 `inserted=0/skipped=2` |
| CLI 安全冒烟 | 缺库 exit 1 且不创建文件；`--limit abc` exit 1；dry-run 只读 |

## 设计 §20 DoD 逐项

| # | 条目 | 状态 | 证据 / 说明 |
| --- | --- | --- | --- |
| 1 | `dev` 分支包含设计文档 | 通过 | `docs/capture-synthesis-design.md` 已在 `9cd80c1` |
| 2 | 热键可在六家 provider 上把剪贴板内容归档到当前 turn | 已实现，GUI 冒烟待做 | `hotkeys.ts` + `manualCapture.ts` + `providerForUrl`（六家 host 映射）；单测覆盖 provider 识别、显式 turn 归档、同 thread 复用 turn、空剪贴板；headless 无法真实按全局热键 |
| 3 | Capture Board 显示六槽位状态、字符数、来源、打开线程 | 通过（实现 + 单测派生逻辑） | `CaptureBoard.tsx`；`getTurnCaptureView` 槽位测试覆盖 captured/manual/parse_failed/capturing/missing/legacy DOM 回退 |
| 4 | Recorder 能捕获至少两家直接聊天响应 | 通过（代码 + fixture + 集成） | ChatGPT/Claude wire adapter + Playwright 集成测试真实 `fetch` SSE；另加 DeepSeek/Kimi/Z.AI adapter |
| 5 | raw 落库、解析失败不丢、重复消息幂等 | 通过 | `store.test.ts` 覆盖小 body/文件溢出/读失败/超时/队列；`normalizer.test.ts` 覆盖 parse_failed 保留 raw、reparse 幂等、跨轮重复 prompt 新建 turn |
| 6 | 综述基于一轮 N 份回答生成，带 `[A-F]` 引用并持久化 | 通过（service 单测；web 真实会话未 E2E） | `prompt.test.ts`（匿名、模板、解析、覆盖率）+ `service.test.ts`（单轮/map-reduce/去重/失败/编辑/来源落库）；`SynthesisPanel` 通过 IPC 持久化；web executor 需登录态，未在 headless 跑真实官网 |
| 7 | 综述可复制/导出 Markdown | 已实现，GUI 冒烟待做 | `SynthesisPanel` Copy / Export（Blob 下载）；无 UI E2E |
| 8 | 单元测试 + 本地集成测试通过 | 通过 | 191 用例；集成测试用本地 `http.createServer` + 路由 proxy，不访问真实 provider |
| 9 | 现有「从 Chorus 发送」流程不回归 | 通过（自动化） | 既有 47 用例全保留并通过；`adapterFactories` 默认 page resolver 不变；completed/error 结果改为 upsert，避免重复行；build 通过。未做真实 GUI 发送冒烟 |

## M5 收尾修复

- synthesis shutdown：`dispose()` 后 executor 调用会抛 `SYNTHESIS_DISPOSED`，避免退出过程中 map-reduce 重新拉起浏览器；对应单测覆盖。
- `settings-set` 增加 patch 白名单/类型校验；`open-external` 仅允许 http/https。
- README 删除语义与 web synthesis 持锁提示已修正。
- 自动化用例从 189 增至 191。

## 已知限制 / 未完成项（不冒充通过）

1. **真实 provider payload 未验证**：fixtures 为合成数据（`fixtures/SOURCE.md` 已声明）；DeepSeek/Kimi/Z.AI endpoint 为 best-effort，需按设计附录 B 抓包替换 fixture。
2. **GUI 手工冒烟未执行**：环境 headless，热键、Capture Board 点击、SynthesisPanel 复制/导出、真实官网 web synthesis 均未人工走查。步骤见 §0.2 与设计 §15.4。
3. **Web synthesis**：专用 tab、provider lock、超时回退已实现，但需要登录态与真实 DOM，未自动化验证。
4. **M4.5 未完成**：诊断页、设置 UI（保留天数/本地模型 endpoint/hotkey）、无引用提示的完整 UI、raw 清理按钮。
5. **性能指标（设计 §17）未测量**：覆盖率、p95、热键 <200ms 等需真实会话压测。
6. **WS parser**：录制框架与 framesent 已实现，但默认没有 adapter 声明 `matchWebSocket`（Z.AI WS 待真实抓包）。

## 结论

Phase 1–3 的代码与自动化验收完成，M4 的 wire adapter/replay/崩溃恢复完成。设计 §20 的 9 项中 7 项有自动化证据，2 项（热键实测、复制/导出 GUI）与 web synthesis 需有 GUI 的环境做人工冒烟；这些限制已在计划、评审记录和本文件中显式标注。
