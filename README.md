# Chorus V2

**换机或新开 Codex 会话请先读[开发交接](docs/v2-handoff.zh.md)**。当前个人原型在 `codex/v2-m4-providers`（[PR #5](https://github.com/TokenBlade/chorus/pull/5)），预算与安装工作在独立的 [PR #6](https://github.com/TokenBlade/chorus/pull/6)。请从交接文档确认版本、登录、验证步骤及评审轮次。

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

## 个人原型（macOS）

新 Mac 首次运行 `./scripts/v2-live-setup.command`，在专用 Chrome 登录本人要使用的站点，然后停止初始化用的 DSH 并正常退出该专用 Chrome。M4 只用记录模式时无需设置 DeepSeek 密钥。

沿用最初登录过三站的 Chorus 专用 Chrome。已登录时不要重新运行初始化脚本，也不要清除配置。退出正占用这份配置的专用 Chrome 实例后，在仓库执行

```sh
npm run personal -- Claude,Gemini 10
```

这会在本机安装并启动隔离的 DSH 和一个可见的专用 Chrome。10 是本次启动所有站点合计的发送尝试上限，最多可设 30，失败也会占用一次。可选站点仅有 ChatGPT、Claude、Gemini。启动时不会自动提问。若要单独检查首页账号和输入控件，可在启动前运行 `npm run personal:check`，检查会打开并关闭同一份配置。

1. 在日常浏览器打开终端显示的本机 DSH 链接，输入 `/chorus`，再从「未分组」打开新会话。
2. 在新会话输入 `/cho record Claude,Gemini 用一句话解释数据库索引`。用 `/cho show 1` 看进度，`/cho read 1 Claude` 看原答，`/cho sources 1` 查来源。续问可以只选一家。
3. 退出前保存草稿。按 Ctrl+C 关闭该原型，重启会沿用配置与本地记录。若网站要求重新验证，由本人在专用 Chrome 完成。遇到拒绝访问、验证码或归属不明时停止，不自动重发。

当前个人入口支持官网收发和记录，未启用驱动模型汇总或 API 回退。网页自动化可能受到各站条款限制，个人原型不代表获准对外发布。实测情况见 [M4 记录](docs/v2-providers.zh.md)。

## 本地验收

- `npm run test:core` 用临时 SQLite 和可控时钟验证提交、恢复和单次汇总。
- `npm run test:browser` 运行浏览器与回收测试。M2 的 A、B 页面显式提供请求、线程、终态和正文计数，M4 在另外三个独立的本地站点验证从可见消息和控件判断归属的流程。
- `npm run test:providers` 单独复验方案 A 的三种页面结构、五轮清单、重启续聊和 DSH 集成。使用系统 Chrome、临时 DSH、合成页面和本地汇总替身。详见 [M4 验收记录](docs/v2-providers.zh.md)。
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
