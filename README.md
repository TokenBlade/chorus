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
