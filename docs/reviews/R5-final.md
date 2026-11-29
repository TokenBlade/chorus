# R5 — 最终验收评审

| 项目 | 内容 |
| --- | --- |
| 评审者 | Kimi K3（`kimi-code-subscription/k3`） |
| 对象 | 全仓库 `9cd80c1..HEAD` + README/DoD/shutdown guard |
| 轮次上限 | 3 |
| 状态 | 第 1 轮 APPROVE（已修复 1 MAJOR + 5 MINOR） |

## 第 1 轮 — APPROVE

Reviewer 独立复跑：typecheck 0 错、23 文件 189 用例、build 通过、replay CLI/缺库/非法参数冒烟一致；DoD 报告没有无证据的“通过”，人工冒烟项如实标注；跨模块 upsert、reparse 锚定、tab 排除、FK 删除、shutdown 顺序均成立；安全面（contextIsolation、无 header/cookie、本地优先）通过。

### MAJOR（已修）

1. map-reduce 在 shutdown 期间可能通过 `runWebExecutor → createDedicatedPage → ensureContext` 重新拉起浏览器。→ `executorFor` 增加 disposed 检查，并给每个 executor 包 `guard()`；map 循环每次调用、最终调用都会在 disposed 时抛 `SYNTHESIS_DISPOSED`，execute 的 catch 在 disposed 时不再写库。新增 service 测试：executor 挂起 → dispose → 释放 → 不得完成/写 output。

### MINOR（已处理）

- `updateSynthesisRun(prompt)` 在 dispose 后可能执行：guard 已覆盖后续 executor 调用；dispose 后的写库路径由 execute 顶部/成功后的 disposed 检查拦截。
- M5 shutdown 代码缺测试：新增 dispose 测试；计划 M5 描述更新。
- `settings-set` 接受任意 patch：新增 `sanitizeSettingsPatch`（仅 DEFAULT_SETTINGS 已知键/类型，含嵌套 synthesis），IPC 使用；新增单测。
- `open-external` 无 scheme 白名单：仅允许 http/https。
- README “删除单条捕获”措辞过度：改为删除规范化回答与引用，raw 按保留期到期。
- web synthesis 锁提示：README/UI 均已注明。
- `docs/reviews/index.md` R5 行更新；删除 dead `unregisterAllHotkeys`。

## 未解决项

无阻塞项。设计 §20 中依赖 GUI 的 3 项仍需人工冒烟（见 `M5-dod.md`）；真实 provider fixture、M4.5 诊断/保留 UI、性能指标为后续工作。
