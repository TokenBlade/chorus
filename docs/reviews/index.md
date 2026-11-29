# 评审记录索引

评审模型：Kimi K3（`kimi-code-subscription/k3`），独立 subagent，只读。
规则：每个评审任务最多 3 轮 verdict；无响应最多重试 1 次后跳过；3 轮仍 BLOCK 则尽最大努力修复并记录未解决项后继续。

| 任务 | 对象 | 轮次 | 最终 verdict | 状态 | 文件 |
| --- | --- | --- | --- | --- | --- |
| R0 | 开发计划 v1/v2 | 2 | APPROVE | DONE | [R0-plan.md](./R0-plan.md) |
| R1 | M1 采集底座/热键/Board | 2 | APPROVE | DONE | [R1-m1.md](./R1-m1.md) |
| R2 | M2 Recorder/adapters | 3 | APPROVE | DONE | [R2-m2.md](./R2-m2.md) |
| R3 | M3 综述 MVP | 1 | APPROVE | DONE | [R3-m3.md](./R3-m3.md) |
| R4 | M4 补齐（若执行） | 2 | APPROVE | DONE | [R4-m4.md](./R4-m4.md) |
| R5 | 最终验收 | 1 | APPROVE | DONE | [R5-final.md](./R5-final.md) |
