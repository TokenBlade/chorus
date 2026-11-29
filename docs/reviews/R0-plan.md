# R0 — 开发计划评审

| 项目 | 内容 |
| --- | --- |
| 评审者 | Kimi K3（`kimi-code-subscription/k3`） |
| 对象 | `docs/capture-synthesis-plan.md` + `docs/capture-synthesis-design.md` |
| 轮次上限 | 3 |
| 当前状态 | 第 2 轮 APPROVE，已处理剩余 1 MAJOR + 5 MINOR，进入实现 |

## 第 1 轮（计划 v1）— BLOCK

### BLOCKERS

1. **长 SSE body 超时**：计划 M1.3 设 60s 超时，但 Playwright `response.text()` 对 SSE 要等流结束；现有 orchestrator 超时 600s。长回答会丢 body，违反 G2/G3。
2. **测试策略与 schema 迁移冲突**：`node:sqlite` 没有 `db.transaction`/`db.pragma`，而 `migrateQueries` 使用 `db.transaction`；计划未定义 `DbLike` 边界，M1 门禁无法通过。

### MAJOR

1. conversation/thread/turn 映射在 M1 手动捕获与 M2 normalizer 重复实现。
2. 「当前活跃 conversation」在主进程无机制实现。
3. `message_key` 无 role/turn，跨轮相同内容会碰撞（重复「继续」等）。
4. M1 把 Board 设为默认视图，但 `provider_results` 同步推迟到 M2，已发送 turn 会显示 missing。
5. Web 合成未考虑 adapter 点 Copy 抢剪贴板（Moonshot）。
6. Recorder 仅过滤 xhr/fetch，漏掉 Chromium 的 `eventsource`。
7. Recorder attach 不幂等，重复广播会重复监听/重复 raw。

### MINOR

`ProviderMessageView` 未定义；M5 无任务拆解；`docs/reviews/index.md` 未创建；`will-quit` 顺序未定；`upsertProviderThread` 未列入文件；`capture-open-thread` 行为未定；activeProviders 跨 tab 冲突；非 2xx 处理无步骤；`每 tap` 笔误；`capture-manual.text?` 与 `capture-paste` 重叠；`anonymize=false` 与 `[A-F]` 覆盖率矛盾；`origin='synthesis'` 无产生路径。

## 第 2 轮（计划 v2）— APPROVE

修订摘要（见计划执行日志）：

- body 读取超时改为 600s 可配置；失败仍插 raw。
- `DbLike` 仅 `exec`/`prepare`；`migrateQueries` 改显式事务；迁移测试覆盖 orphan query。
- 新增 M1.3 `CaptureNormalizer`，手动与 wire 共用。
- 新增 `set-active-conversation` IPC。
- 无 providerMessageId 的 `message_key` 加 `role + turnId`（有意加强设计 §8.4）。
- Board 增加旧 `provider_results` 回退；否则默认 Answers。
- web 合成白名单 chatgpt/claude/gemini。
- Recorder 支持 `eventsource`、attach 幂等、per-page active。
- 其余 MINOR 全部落到对应小节。

### 第 2 轮意见及处理

- MAJOR：手动/assistant 捕获的 turn 复用语义不清。→ M1.3 `resolveTurn` 改为 role-aware：assistant 复用最近 query（无则建 `(captured)`），user 才按 prompt 匹配；M1.6 明确传 `role:'assistant'`。
- MINOR 1：`insertMessage` 的 capture 参数改可选（手动捕获无 captures 行）。
- MINOR 2：`createDedicatedPage` 在 M2.7 标记为必须实现。
- MINOR 3：M3.2 签名改为 `ProviderMessageView` / `computeCitationCoverage(finalAnswer, labels)`。
- MINOR 4：thread URL 写明「写时归一化 + 读时对旧值归一化后比较」。
- MINOR 5：M3.3 记录 web synthesis 持锁最长 600s 的接受代价与 UI 提示要求。

## 未解决项

（暂无）

