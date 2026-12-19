# Chorus V2 隔离安装、恢复与实测交接

## 当前可用范围

开发基线 `1fcb63d`。M0–M3 已合入 codex/v2。macOS、系统 Chrome 159、Node 24.20、npm 11.19、DSH 0.3.0-rc.4。工作侧只输入 `/chorus`，展开「未分组」选择独立会话。完整命令见 [README](../README.md)。

| 路径 | 结果 | 证据和边界 |
| --- | --- | --- |
| M0 [PR 1](https://github.com/TokenBlade/chorus/pull/1) | PASS | 归档安装、独立可见回执与重开。DSH 原生空白命令仍不可见。 |
| M1 [PR 2](https://github.com/TokenBlade/chorus/pull/2) | PASS | 真实 SQLite，受控时钟、模拟模型与服务，12 项。 |
| M2 [PR 3](https://github.com/TokenBlade/chorus/pull/3) | PASS | 真实 Chrome、两种本地页面，13 组并发、26 次提交。 |
| M3 [PR 4](https://github.com/TokenBlade/chorus/pull/4) | PASS | 三次真实 DSH Web、Chrome、30 秒慢站与重启，网页和模型为本地替身。 |
| M4 [草稿 PR 5](https://github.com/TokenBlade/chorus/pull/5) | BLOCKED | 三站缺少经核实的自动化许可。官网调用为零，无实测通过率。 |
| M5 单独驱动冒烟 | PASS | 真实 V4.1 Flash，一次固定合成短题。无真实官网或汇总。 |
| M5 双官网闭环 | BLOCKED | 缺少两家通过验收的真实官网及本人在场逐项核对。 |
| M6 | NOT RUN | 由本人判断产品价值。 |

## 干净安装和卸载

在本分支的干净副本运行下列命令。测试只创建本次专用的临时目录、回环服务和 Chrome 进程。测试结束后清理。预算模拟不需要真实账号。

```sh
npm ci
npm run typecheck
npm run build
npm run test:budget
npm test
```

构建输出 `dist/dsh-plugin-chorus-2.0.0-dev.tgz`，M5 修复后本地重装归档 SHA-256 为 `483f2eb0d196f9e71aaa017b913f1ae35e5c0b3b69c2d004cf85aa73b3fc683c`。先前唯一一次付费单题使用的是 M3 归档，SHA-256 为 `0bc176eec2b8dd5aa39e7884c07df84e1f5ad875fb7e6afccaaedb5bdcb29769`。
以下手动步骤只验证基础交互。请在仓库根目录的独立终端操作，保留解包目录直到卸载完成。不要用日常 DSH 配置、个人 Chrome 窗口或工作区。临时 Web 地址只在本机使用，不复制到报告。

```sh
export CHORUS_DEMO="$(mktemp -d)"
export HOME="$CHORUS_DEMO" DSH_HOME="$CHORUS_DEMO/dsh" DSH_TELEMETRY_DISABLED=1
mkdir "$CHORUS_DEMO/workspace"
tar -xf dist/dsh-plugin-chorus-2.0.0-dev.tgz -C "$CHORUS_DEMO"
cd "$CHORUS_DEMO/workspace"
dsh plugin --profile web add "$CHORUS_DEMO/package" --offline --ignore-scripts
dsh web --host 127.0.0.1 --port 0 --no-open
```

在单独的空白 Chrome 配置中打开本机链接，输入 `/chorus`，从侧栏进入后输入 `/choruscheck 索引` 并核对唯一回执。归档本身未启用外网服务。完整的本地演示由 `npm run test:e2e` 在隔离配置中注入测试站和测试模型。不要把测试夹具装进有凭据的配置。

按 Ctrl+C 停止本次 Web 后，可在同一终端重启最后一条命令，重开会话核对记录。卸载用 `dsh plugin --profile web remove dsh-plugin-chorus`，退出该终端。手动演示目录由本人保管，仅清理自己新建的目录。测试在隔离配置下写入回执后立即停机，卸载重装，按原名找到会话、核对旧回执并再次发送合成问题，随后再次卸载。以合成 V1 文件为哨兵，不读取日常 DSH 或真实 V1 数据。

## 记录与恢复

- DSH 0.3.0-rc.4 默认每 5 秒定期写入会话投影。M3 刚建立会话就停机，重启后侧栏可能显示「未命名」。使用 M3 时请等待写入后再关闭。M5 在创建时显式保存标题，若提示保存未确认，请在「未分组」核对，不要反复创建。

- 关闭页面不取消远端任务。用 `/cho history`、`/cho show 1`、`/cho sources 1` 和 `/cho read 1 B` 查询，按实际序号和服务替换。冻结前 show 有时显示 record，须结合各服务 pending 状态查看。长文本可展开命令结果。
- 重启后沿用原 DSH_HOME 和原侧栏会话。停机备份专用会话数据、chorus-v2/host.sqlite 和 records.sqlite 及其 WAL 文件，权限仅限本人。不得上传数据库或带令牌的地址。
- 网络中断或进程退出时保留原记录。先核对官网线程，再决定是否人工补救。不要重放未知提交、清除浏览器锁或重发 pending / unknown 的模型调用。无完整材料时不会生成替代回答。工作侧传递要求原会话处于打开状态，调用 share 会触发工作模型。

## 自动化预算与本次实测

2026-12-19 核对 [DeepSeek 官方模型与价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)，`deepseek-flash` 指向 DeepSeek-V4.1-Flash-1214。输入未命中、命中和输出的最高单价分别为每百万 2、0.04、8 元。按整窗 1,048,576 输入 token、512 输出 token 预留 **2.101248 元**，固定 1 次，仅官方 Messages 端点，无工具、重定向、插件清单和重试。仅 DSH 自身管理专用配置的凭据。

- `npm run test:budget` 覆盖多进程预留、重复调用、用量异常、拒绝回退与实际 DSH 的模拟计费。第一次模拟发现 DSH 默认附带插件清单，白名单拒发。在临时配置关闭该扩展后模拟通过。
- `npm run test:live:driver` 已执行一次，题为「请用一句话说明什么是数据库索引，单次回答不超过50字。」官方响应 560ms，未命中输入 19、输出 14 tokens，27 字，Chrome 中确认 done。按周末空闲费率估计 0.000075 元，实际扣款以账单为准。按最高价保守结算 **0.00015 元**，未结算预留 **0 元**，预算可用 **49.99985 元**。
- 共享账本位于本人 Library/Application Support/ChorusV2-Acceptance/v2-mvp-budget.sqlite，跨分支、进程和日期累计。已初始化，不得重置或改用新文件。该单题键已消费，不要再次提交。用量不明保留全额预留，先向服务商核账。账本损坏、余额不足、模型或价格不能确认时停止外发。后续用例须独立核准，复用同一账本和每次调用前的原子预留。当前单题适配器不接受其他问题或汇总。
- 真实调用前已用同一 M3 归档及模拟传输验证。之后共享发送前二次检查预留的逻辑，修改标题持久化，并用模拟传输复验。真实单题仍锁定原归档哈希和已消费的账本键，不会用新包重放。

## M5 现场复验

`npm run test:live:e2e` 当前为阻塞检查，退出 2，绝不自动改用替身。先按 M4 清单完成至少两个获准站点的连接与逐份人工回查，接入经过限额审查的多轮驱动，明确目标、题目、次数和预算。由本人在专用空工作区、DSH 和 Chrome 中逐步操作。回答要求不超过 1000 字，超限保留全文并记录。工作模型若会调用付费接口也须计入总额。

1. 双站同问，收齐汇总，驱动单独解释，只追问一家。核对原答 ID、线程、每轮接收目标和驱动次数。
2. 先等一家完成，再立即汇总，仅传选中的综合回答。重启离线核对原答、缺失项及冻结来源。真实迟到本次 NOT RUN，只有 M3 的受控慢站证据。
3. 逐轮记录耗时、异常、是否人工介入。用空白配置重装复测、卸载并由本人确认日常环境不受影响。全部通过前保留草稿，不发布到 main。

## M6 本人实用对照

真实闭环通过后，按组交替先用原有手工流程或 Chorus。两题使用相同服务数、相同时间限制和相近的回答长度，再把有用结论带回正在做的工作。每题记录主动操作秒数、打断次数、是否重读全部原答、是否复用结论、误收修复秒数及隐私或归属异常。

| 组 | 先做 | 题 A | 题 B |
| --- | --- | --- | --- |
| 1 | 手工 A | 离线笔记多设备编辑如何合并冲突 | 离线任务列表多设备删除与修改如何协调 |
| 2 | Chorus A | SQLite 长读导致 WAL 增长如何排查 | SQLite 写入争用如何排查并限时恢复 |
| 3 | 手工 A | 个人知识库怎样降低多源摘要遗漏 | 个人研究记录怎样避免引用过时结论 |

建议在至少两组节省主动操作时间、没有增加打断或发生隐私与误归属事故时考虑继续。由本人决定继续、修订或停止。
