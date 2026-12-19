#!/bin/zsh -f
set -eu
umask 077

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
root="$HOME/Library/Application Support/ChorusV2-Acceptance"
if ! command -v dsh >/dev/null || ! command -v node >/dev/null; then
  print -u2 '未找到 dsh 或 node，请先检查本机安装。'
  exit 1
fi
mkdir -p "$root"/{chrome,dsh,home,workspace}
cd "$root/workspace"

print '这是人工验收窗口，不会自动读取官网内容或调用付费模型。'
print '1. 在专用 Chrome 中确认 ChatGPT、Claude 和 Gemini 均可提问。'
print '2. 将下方 DSH 的本机链接复制到同一个 Chrome 的新标签页。请勿分享链接。'
print '3. 在 DSH 设置 → 模型 → DeepSeek API 中保存密钥，不要输入对话框或终端。'
print '4. 保持此窗口运行；完成后按 Ctrl+C 停止 DSH。再次启动会复用专用配置。'
/usr/bin/open -na 'Google Chrome' --args "--user-data-dir=$root/chrome" \
  --no-first-run --no-default-browser-check https://chatgpt.com/ https://claude.ai/ https://gemini.google.com/app

exec /usr/bin/env -i PATH="$PATH" HOME="$root/home" DSH_HOME="$root/dsh" \
  LANG=en_US.UTF-8 DSH_TELEMETRY_DISABLED=1 \
  dsh web --host 127.0.0.1 --port 0 --no-open
