# Chorus V2

macOS、系统 Google Chrome、Node 24.20、npm 11 和 DSH 0.3.0-rc.4。开发基线为 codex/v2。
V1 原文件封存在 frozen-v1，不属于工作区，复现旧版请使用 v1.0.0 标签。

在干净目录运行 `npm ci`、`npm run typecheck`、`npm run build`、`npm run test:host`。
构建产物为 dist/dsh-plugin-chorus-2.0.0-dev.tgz。测试从归档解包并安装到临时 DSH，截图写入 evidence/host.png。
全套本地测试运行 `npm test`。请使用空白测试配置，不要安装到日常账号。

工作侧输入 `/chorus`，展开侧栏「未分组」选择新建的 Chorus 会话。
用 `/choruscheck 合成问题` 验证回执。DSH 在空白页隐藏普通命令结果，
所以插件用一对无模型步骤的本地开启事件初始化独立会话。关闭标签后可在侧栏重开。
原始空白页对照保留在 scripts/v2-preflight.mjs。

参见[设计](docs/v2-design.zh.md)与[验收计划](docs/v2-implementation-plan.zh.md)。

## 本地验收

- `npm run test:core` 用临时 SQLite 和可控时钟验证提交、恢复和单次汇总。
- `npm run test:browser` 启动回环测试站，在系统 Chrome 的两个页面实际填写、发送与回收。仅接受专用临时配置与单个回环来源。测试站提供明确的请求、线程、消息、生成终态及正文块数与字符数证据，缺失或冲突时不认定完整。公式优先读取 data-math 或 TeX 注解。
- A、B 为测试页面。其 DOM 协议和质量验证不能代表任何真实官网。

## DSH 中的独立会话

在原工作会话执行 `/chorus`。在「未分组」里打开对应的 Chorus 会话。所有问题和查阅操作都在这条独立会话中用 `/cho` 命令完成。不要把问题作为普通 DSH 消息发送。工作入口不接受正文。

| 在 Chorus 会话输入 | 结果 |
| --- | --- |
| `/cho ask A,B 合成问题` | 并发提问并在收齐、耗尽或截止时冻结汇总。返回序号和轮次 ID。 |
| `/cho record B 合成问题` | 只问 B 并保存原答，不自动汇总。 |
| `/cho direct 解释一下` | 直接问驱动，使用本会话已有的最终回复，不查询网页。 |
| `/cho now 1` | 请求立即冻结第 1 轮。仅采用已持久化的合格原答。 |
| `/cho show 1`、`/cho history` | 主动查阅进度和综合回答，展示未纳入项。长文本可展开 DSH 命令结果。 |
| `/cho sources 1`、`/cho read 1 B` | 查看各版本、选入状态和来源，或读取 B 的完整回答。 |
| `/cho share 1 answer` | 向创建它的工作会话提交第 1 轮最终回答，会触发工作模型。工作会话必须打开。 |
| `/cho share 1 B`、`/cho share 1 context` | 分别传递 B 的原答，或本轮问题和最终回答。每次命令单独发送，传递前可用 read 预览。 |

未明确执行 share 时，工作会话不会收到 Chorus 正文。重复 now 不会重调模型。
pending 表示尚无已确认的结果，unknown 表示结果不明，disabled 表示没有可用驱动。
宿主重启后在侧栏重开同一会话并查询历史。请先核对未完成的网页或模型请求，插件不会自动续发。
本地记录和宿主映射分别位于专用 DSH_HOME 下的 chorus-v2/records.sqlite 与 host.sqlite，保留该目录及 DSH 会话数据。

`npm run build && npm run test:e2e` 在独立临时 HOME 连续执行三组测试，使用真实系统 Chrome、DSH Web、SQLite、两个回环页面和本地驱动模型替身。仅测试夹具在临时宿主提供浏览器与模型，归档不包含夹具。没有注入服务时只能使用本地回执、历史和已保存的结果。请勿将 tests/fixture 安装到日常配置。测试日志只记录合成标记、事件类别和时间。
