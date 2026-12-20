# Chorus V2 换机交接

2026-12-20 · 接续 **M4 个人原型** · 最近一次功能提交 `ffcdee5`。以下是交接时的快照，新提交以 Git 和 PR 为准。无需原 Codex 对话或旧机的测试日志即可继续本地开发。

## 新 Mac 从这里开始

```sh
git clone --branch codex/v2-m4-providers https://github.com/TokenBlade/chorus.git
cd chorus
git status -sb
git log -1 --oneline
git merge-base --is-ancestor ffcdee5 HEAD
git branch -r
```

上面的祖先检查成功时无输出，退出码为 0。已有仓库先确认工作树干净，执行 `git fetch origin`，切到 `codex/v2-m4-providers`，用 `git pull --ff-only` 更新。若分支已合并，查 [PR #5](https://github.com/TokenBlade/chorus/pull/5) 的实际目标和合并结果。不要覆盖本机尚未提交的工作。

| 分支 | 交接状态 | 下一步 |
| --- | --- | --- |
| `main` | V1，`80be09a` | 仅作参考。V2 中的 `frozen-v1/` 保持冻结。 |
| `codex/v2` | M0–M3 已合入，`1fcb63d` | 通过 [#1](https://github.com/TokenBlade/chorus/pull/1) 宿主、[#2](https://github.com/TokenBlade/chorus/pull/2) 核心、[#3](https://github.com/TokenBlade/chorus/pull/3) 浏览器、[#4](https://github.com/TokenBlade/chorus/pull/4) DSH 集成。 |
| `codex/v2-m4-providers` | [#5](https://github.com/TokenBlade/chorus/pull/5) 草稿，真实双站短题已通，完整验收未过 | 在原分支、原 PR 续做。评审 3/3，最终 BLOCK，后续自审。禁止第 4 轮。 |
| `codex/v2-m5-delivery` | [#6](https://github.com/TokenBlade/chorus/pull/6) 草稿，`d14f64b`，与 M4 同基线并行 | 评审 2/3，最终 BLOCK。剩余一轮留给真实交付。已有预算、单题驱动和快速重装修复，不含 M4。 |

编号用[实现计划 §5](v2-implementation-plan.zh.md#5-里程碑与通过条件)。设计 §6.5 是早期能力拆分。两条草稿均以 `codex/v2` 为目标。M4 通过后再将最新开发基线带入 M5，重点核对 `package.json` 和 `tests/host.mjs` 的双边修改。查看交付分支的历史说明可运行 `git show origin/codex/v2-m5-delivery:docs/v2-delivery.zh.md`。其中官网调用为零描述的是当时的 M5 测试，最新个人实测见 [M4 记录](v2-providers.zh.md)。

M4 第三轮审查对象为 `b0e6faa`。后续 `b7a0223` 修复已核实接收却提前停测、预填草稿残留、正文超时误判，`ffcdee5` 接入个人模式。这些增量经过自审和测试，未取得独立评审 PASS。不要为追求 PASS 重新计数。M6 由本人实用后判断，未执行。

## 第一步，先跑无凭据验收

原机验证组合为 macOS、系统 Google Chrome 159、Node 24.20.0、npm 11.19.0、DSH 0.3.0-rc.4、pnpm 11.25.0。优先复现这组版本。Node 需要内置 SQLite 和 TypeScript 执行能力。系统 Chrome 由 Playwright 的 `channel: 'chrome'` 启动。仓库依赖用 npm，DSH 装插件会调用 pnpm。没有 DSH 时，可在配置好 Node 和系统 Chrome 后执行以下安装命令。

```sh
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
npm install --global --prefix "$HOME/.local" @deepseek-ai/dsh@0.3.0-rc.4 pnpm@11.25.0
```

在新机终端和 Codex 终端分别确认能找到这些命令。以下测试会在临时目录安装本地插件、启动隔离的 Chrome 和只监听本机的 DSH。无需打开旧机的浏览器、登录三站或配置 DeepSeek。

```sh
node -v
npm -v
dsh --version
pnpm --version
npm ci --no-audit --no-fund
npm run typecheck
node scripts/v2-preflight.mjs
npm test
```

- `npm test` 已包含构建和打包。交接时全套 60 项，要求没有失败或跳过。仅跑浏览器与 DSH 专项可用 `npm run test:providers`。核心单独运行 `npm run test:core`。
- 原生空白会话探针可能报告 `WARN No visible command result`。当处理器和 WebSocket 均通过时，以 `npm run test:host` 的独立会话可见回执与重开测试判断。若插件注册、回包或重开失败，仍需排查。
- DSH 插件安装使用 `--offline --ignore-scripts`。若新机缺包，先定位缺失的 CLI、版本或缓存。不要全局关闭校验。不要照搬实现计划中 V1 调研用的 Electron 环境变量和兼容安装参数。
- 推送及评审前另查 `gh auth status`、`gh repo view TokenBlade/chorus --json viewerPermission` 和 `agy models`。原机 gh 2.108.0、agy 1.6.1。新机需独立登录。GitHub 连接器曾能读却不能更新 PR，`gh` 成功。确认有 `gemini-4-neon-high` 后按 [AGENTS.md](../AGENTS.md) 计时和累计轮次。不要复制旧评审会话标识。旧机的系统权限和单次夜间任务授权不随 Git 迁移。

交接时已在原 Mac 从 GitHub 全新克隆 `ffcdee5`，安装、类型检查、无凭据探针和全量测试均退出 0，60/60 通过，未跳过。探针出现上述空白页警告。该验证使用原机的工具链和缓存，没有访问官网账号或调用付费模型。另一台 Mac 仍须独立复验。

## 第二步，只初始化一次专用 Chrome

1. 在新 Mac 运行 `./scripts/v2-live-setup.command`。在新开的专用 Chrome 中由本人登录目标站点。脚本还会启动初始验收 DSH，M4 记录模式无需填写 API Key。按 Ctrl+C 停止该 DSH，保存草稿后正常退出这一个专用 Chrome 实例。关掉最后一个窗口后，macOS 可能仍保留后台进程。
2. 可选运行 `npm run personal:check`，仅查看三站首页是否可用，不发送问题。任一站未准备好都可能返回 2，应按站看结果。账号控件可见不能证明当前账号身份，先由本人确认。遇到 403、验证码、登录失效时停止该站，不尝试绕过。
3. 在仓库执行 `npm run personal -- Claude,Gemini 10`。终端给出 DSH 本机链接，勿外传。10 是本次启动的总发送尝试上限，问两站一次占两次，失败也占用。开发时共享这一实例，在新标签页查看官网原答。
4. 工作会话只输入 `/chorus`，到「未分组」打开独立会话。下列示例第一条会向两家官网外发，后面三条只查本地。已有会话请替换序号。

```text
/cho record Claude,Gemini 请用一句话说明什么是数据库索引，回答不超过50字。
/cho show 1
/cho sources 1
/cho read 1 Claude
```

5. 退出前等落库，保存网页草稿，再按 Ctrl+C。下次直接运行同一条 `npm run personal` 启动命令，重开侧栏原会话。登录过期由本人重新验证。M4 仍可能在新建后立即停机时丢失侧栏标题，先等几秒，重启后也检查「未命名」。M5 已单独修复。
6. 本机数据根目录为 `~/Library/Application Support/ChorusV2-Acceptance/`。浏览器固定使用 `chrome/`，初始验收 DSH 为 `dsh/`，个人 DSH 为 `personal/dsh/`。后者的 `receipts.sqlite` 防止重复发送，`chorus-v2/records.sqlite` 保存原答，`chorus-v2/host.sqlite` 关联宿主会话。Git 只交接代码和经验。不要移动 Cookie、钥匙串、私密对话或带令牌链接。不要清锁、清库或把半套数据库当成完整恢复。新机默认从新的本地对话开始。

## 现场排障经验

| 观察 | 优先检查 |
| --- | --- |
| 旧机双站短题经 DSH 各收一份，重开后 URL、指纹、正文相同 | 证明了一次短文本闭环和只读复查。前两题曾失败，修复后重读不计首次成功。尚未验证真实续问、复杂格式和五轮质量。ChatGPT 曾返回 403，未提交。 |
| 每次启动都要求登录或提示 `profile-in-use` | 检查是否在使用上述原目录。不要另建临时个人配置。保留 Chrome 正常 macOS 凭据存储。启动器只转发一次中断，避免重复信号。 |
| 回放成功，真实页面却没收回 | 真实页面入口是 `packages/browser/src/web.ts`，共用流程在 `adapter.ts`。Claude 曾有多个 main，最终正文在独立 Markdown 容器。Gemini 改用 section 和 data-test-id。优先按语义属性定位，仅在末条回答范围检查终态，别把操作栏或思考过程计入正文。先留最小脱敏回归样本，复验 `packages/browser/test/personal.test.mjs`。 |
| 重复问题、DOM 重绘、发送后断连 | `journal.ts` 在点击前写请求绑定摘要与消息基线。核对原线程、问题、消息指纹与尝试记录。接收未知先 verify，已生成只重取，禁止盲目重发或静默换线程。最终不确定由人核对。冻结后迟到答复只归档。 |
| 看到 `record`、`disabled` 或 `pending` | 结合每站状态和 `sources` 判断。M4 个人入口没有摘要驱动，不能用测试替身冒充真实模型。普通宿主插件单独安装也不会注册真实站点。个人插件由 `scripts/personal.mjs` 单独注入。 |
| `test:live:providers` 返回 2 | 这是隔离批测入口，注册表未启用。个人模式和批测分开。咨询服务商不阻塞个人原型开发，个人使用也不证明已获许可。不得将个人数据、真实网页或未脱敏日志提交给审查者。 |

## 付费测试前必须接续原账本

DeepSeek V4.1 Flash 的 V2 自动化测试跨机器、分支及会话**累计上限为 50 元**。交接时共 1 次固定短题，保守计费 0.00015 元，预留 0 元，可用 49.99985 元。原单题标识已消费，不得重放。M4 个人记录模式不使用此账本或 API。

仅需本地开发时可跳过迁移。恢复付费测试前，停止旧机的付费进程，指定唯一记账设备。账本文件位于数据根目录的 `v2-mvp-budget.sqlite`。旧机已另存私有 SQLite 备份及 `SHA256SUMS`，未入 Git。如果此后发生新费用，必须重新备份，不得从旧快照恢复较大余额。通过私人安全通道传输。新机在备份目录中核对并导入，以下命令对已存在的目的文件停止操作。

```sh
(
  set -eu
  umask 077
  shasum -a 256 -c SHA256SUMS
  test "$(sqlite3 -readonly v2-mvp-budget.sqlite 'PRAGMA quick_check;')" = ok
  test "$(sqlite3 -readonly v2-mvp-budget.sqlite 'PRAGMA application_id;')" = 1128813140
  sqlite3 -readonly v2-mvp-budget.sqlite 'SELECT count(*),sum(charge),sum(CASE WHEN charge IS NULL THEN reserved ELSE 0 END) FROM calls;'
  root="$HOME/Library/Application Support/ChorusV2-Acceptance"
  mkdir -p "$root"
  test ! -e "$root/v2-mvp-budget.sqlite"
  test ! -L "$root/v2-mvp-budget.sqlite"
  cp -n v2-mvp-budget.sqlite "$root/v2-mvp-budget.sqlite"
  chmod 600 "$root/v2-mvp-budget.sqlite"
  cmp v2-mvp-budget.sqlite "$root/v2-mvp-budget.sqlite"
)
```

交接快照应显示 `1|15000|0`，金额单位是 10⁻⁸ 元。核对账本属主和模式 600。切到 M5 分支后，在仓库根目录执行 `node --input-type=module -e "import {reportLiveBalance} from './tests/live/report.mjs'; reportLiveBalance()"`。缺账本、账目有差异、凭据未配置、官方模型版本或费用上界未确认时停止付费调用。禁止执行空账本初始化、双机各自计费或用本页的余额代替账本。

## 给下一次 Codex 会话

> 我在新 Mac 继续 Chorus V2。先读 AGENTS.md、docs/v2-design.zh.md 的 D01–D17、docs/v2-implementation-plan.zh.md、docs/v2-handoff.zh.md 和 docs/v2-providers.zh.md。核对远端与 PR #5、#6。继续 codex/v2-m4-providers 和原 PR #5，保留 M5 独立分支。先跑不外发的本地验收。首要验证 Claude、Gemini 在同一专用 Chrome 的真实续问、重启后线程归属和 Markdown 保真。每轮明确目标、问题、尝试上限及费用。短题先行，技术题要求回答不超过 1000 字。逐站记录五轮首次成功、恢复、人工干预和完整性对照，每站至少四份完整自动回收。单次双站成功不算 M4 通过。ChatGPT 遇到拒绝访问时记录并停止。M4 评审 3/3 已用完，M5 已用 2/3。不得重置 DeepSeek 累计 50 元预算，未迁移并核对原账本前不付费。未经本人确认不代签 M6，不发布 main。

建议下一轮优先复用[五题清单](../packages/browser/src/acceptance.ts)。在同一个 Chorus 会话做第 1–2 题，另开会话做第 3 题，再另开会话做第 4–5 题。续问检查该站官网 URL 延续、消息指纹变化和未选站提交数不变。人工逐份对照问题、原答、代码换行、表格和末尾。记录仅保留脱敏序号和结论。正式验收条件以实现计划为准。
