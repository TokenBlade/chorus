export type Lang = 'en' | 'zh'

const translations = {
  en: {
    // Welcome page
    'app.title': 'Multi-LLM Orchestrator',
    'app.subtitle': 'What would you like to explore today?',

    // Sidebar
    'sidebar.open': 'Open sidebar',
    'sidebar.close': 'Close sidebar',
    'sidebar.newChat': 'New chat',
    'sidebar.noConversations': 'No conversations yet',
    'sidebar.more': 'More options',
    'sidebar.rename': 'Rename',
    'sidebar.remove': 'Remove',
    'sidebar.renamePlaceholder': 'Rename chat',
    'sidebar.renameSave': 'Save',
    'sidebar.renameCancel': 'Cancel',

    // Query input
    'input.placeholder': 'Enter your prompt here...',
    'input.hint': 'Cmd+Enter to send',
    'input.send': 'Send',
    'input.running': 'Running...',

    // In-thread input
    'inThread.chattingWith': 'Chatting with',
    'inThread.placeholder': (provider: string) => `Follow up with ${provider}...`,
    'inThread.sendTo': (provider: string) => `Send to ${provider}`,

    // LLM selector
    'llm.addHint': 'Add an LLM',
    'llm.addTitle': 'Add LLM',
    'llm.removeTitle': (name: string) => `Remove ${name}`,

    // Provider card
    'status.waiting': 'Waiting...',
    'status.generating': 'Generating...',
    'status.thinking': 'Thinking...',
    'action.copyLink': 'Copy link',
    'action.chat': 'Chat with this provider',
    'action.copy': 'Copy response',
    'action.good': 'Good response',
    'action.bad': 'Bad response',

    // Turn
    'turn.you': 'You',
    'turn.to': 'to',

    // Theme
    'theme.change': 'Change theme',

    // Theme names
    'theme.snowlight': 'Snowlight',
    'theme.sandstone': 'Sandstone',
    'theme.obsidian': 'Obsidian',

    // Capture board
    'capture.title': 'Capture Board',
    'capture.openThread': 'Open thread',
    'capture.paste': 'Paste',
    'capture.delete': 'Delete',
    'capture.chars': 'chars',
    'capture.rawWaiting': 'Raw saved — waiting for parser update',
    'capture.emptyHint': 'Chat in Chromium, copy an answer and press Cmd+Shift+9, or click Paste.',
    'capture.source.manual': 'Manual',
    'capture.source.dom': 'Auto (DOM)',
    'capture.source.wire': 'Auto (wire)',
    'capture.status.waiting': 'Waiting',
    'capture.status.capturing': 'Capturing…',
    'capture.status.captured': 'Captured',
    'capture.status.manual': 'Manual',
    'capture.status.parse_failed': 'Parse failed',
    'capture.status.missing': 'Missing',
    'view.board': 'Capture',
    'view.answers': 'Answers',

    // Synthesis (Phase 3)
    'synthesis.button': 'Synthesize',
    'synthesis.open': 'Open synthesis panel',

    'synthesis.panelTitle': 'Synthesis',
    'synthesis.close': 'Close synthesis panel',
    'synthesis.executor': 'Executor',
    'synthesis.executor.web': 'Web session',
    'synthesis.executor.local': 'Local model',
    'synthesis.executor.api': 'API (not available)',
    'synthesis.provider': 'Synthesizer',
    'synthesis.mode': 'Mode',
    'synthesis.mode.balanced': 'Balanced',
    'synthesis.mode.concise': 'Concise',
    'synthesis.mode.critical': 'Critical',
    'synthesis.generate': 'Generate synthesis',
    'synthesis.generating': 'Synthesizing…',
    'synthesis.regenerate': 'Regenerate',
    'synthesis.copy': 'Copy',
    'synthesis.copied': 'Copied',
    'synthesis.export': 'Export Markdown',
    'synthesis.edit': 'Edit',
    'synthesis.save': 'Save',
    'synthesis.cancel': 'Cancel',
    'synthesis.sources': 'sources',
    'synthesis.citations': 'Sources',
    'synthesis.coverage': 'Citation coverage',
    'synthesis.consensus': '1. Consensus',
    'synthesis.disagreements': '2. Disagreements',
    'synthesis.uniqueInsights': '3. Unique insights',
    'synthesis.finalAnswer': '4. Combined answer',
    'synthesis.uncertainties': '5. Uncertainties',
    'synthesis.rawFallback': 'Could not split the five sections; showing the raw response.',
    'synthesis.noRun': 'No synthesis yet. Pick an executor and generate one.',
    'synthesis.loading': 'Loading synthesis…',
    'synthesis.history': 'Run history',
    'synthesis.running': 'Building prompt / waiting for the synthesizer / parsing…',
    'synthesis.lockHint': 'Web synthesis is using this provider. Sends from Chorus to it will wait until synthesis finishes (up to 10 minutes).',
    'synthesis.lowSources': 'Fewer than 2 sources — the synthesis may add limited value.',
    // Provider labels (only Chinese models need Chinese names)
    'provider.chatgpt': 'ChatGPT',
    'provider.claude': 'Claude',
    'provider.gemini': 'Gemini',
    'provider.deepseek': 'DeepSeek',
    'provider.moonshot': 'Kimi',
    'provider.zai': 'Z.ai',
  },
  zh: {
    'app.title': '多模型协作平台',
    'app.subtitle': '今天想探索什么？',

    'sidebar.open': '打开侧栏',
    'sidebar.close': '关闭侧栏',
    'sidebar.newChat': '新对话',
    'sidebar.noConversations': '暂无对话',
    'sidebar.more': '更多操作',
    'sidebar.rename': '重命名',
    'sidebar.remove': '移除',
    'sidebar.renamePlaceholder': '重命名对话',
    'sidebar.renameSave': '保存',
    'sidebar.renameCancel': '取消',

    'input.placeholder': '输入你的问题...',
    'input.hint': 'Cmd+Enter 发送',
    'input.send': '发送',
    'input.running': '运行中...',

    'inThread.chattingWith': '正在与',
    'inThread.placeholder': (provider: string) => `继续与 ${provider} 对话...`,
    'inThread.sendTo': (provider: string) => `发送给 ${provider}`,

    'llm.addHint': '添加模型',
    'llm.addTitle': '添加模型',
    'llm.removeTitle': (name: string) => `移除 ${name}`,

    'status.waiting': '等待中...',
    'status.generating': '生成中...',
    'status.thinking': '思考过程',
    'action.copyLink': '复制链接',
    'action.chat': '与此模型对话',
    'action.copy': '复制回复',
    'action.good': '好的回复',
    'action.bad': '差的回复',

    'turn.you': '你',
    'turn.to': '对',

    'theme.change': '切换主题',

    // Theme names
    'theme.snowlight': '雪光',
    'theme.sandstone': '砂岩',
    'theme.obsidian': '黑曜石',

    // Capture board
    'capture.title': '采集面板',
    'capture.openThread': '打开线程',
    'capture.paste': '粘贴',
    'capture.delete': '删除',
    'capture.chars': '字符',
    'capture.rawWaiting': '原始数据已保存，等待解析器更新',
    'capture.emptyHint': '在 Chromium 中聊天，复制回答后按 Cmd+Shift+9，或点击“粘贴”。',
    'capture.source.manual': '手动',
    'capture.source.dom': '自动 (DOM)',
    'capture.source.wire': '自动 (网络)',
    'capture.status.waiting': '等待中',
    'capture.status.capturing': '采集中…',
    'capture.status.captured': '已捕获',
    'capture.status.manual': '手动捕获',
    'capture.status.parse_failed': '解析失败',
    'capture.status.missing': '缺失',
    'view.board': '采集',
    'view.answers': '回答',

    // Synthesis (Phase 3)
    'synthesis.button': '生成综述',
    'synthesis.open': '打开综述面板',

    'synthesis.panelTitle': '综述',
    'synthesis.close': '关闭综述面板',
    'synthesis.executor': '执行方式',
    'synthesis.executor.web': '官网会话',
    'synthesis.executor.local': '本地模型',
    'synthesis.executor.api': 'API（暂不可用）',
    'synthesis.provider': '合成模型',
    'synthesis.mode': '模式',
    'synthesis.mode.balanced': '均衡',
    'synthesis.mode.concise': '简洁',
    'synthesis.mode.critical': '批判',
    'synthesis.generate': '生成综述',
    'synthesis.generating': '生成中…',
    'synthesis.regenerate': '重新生成',
    'synthesis.copy': '复制',
    'synthesis.copied': '已复制',
    'synthesis.export': '导出 Markdown',
    'synthesis.edit': '编辑',
    'synthesis.save': '保存',
    'synthesis.cancel': '取消',
    'synthesis.sources': '份来源',
    'synthesis.citations': '来源',
    'synthesis.coverage': '引用覆盖率',
    'synthesis.consensus': '1. 共识',
    'synthesis.disagreements': '2. 分歧',
    'synthesis.uniqueInsights': '3. 独有洞见',
    'synthesis.finalAnswer': '4. 综合回答',
    'synthesis.uncertainties': '5. 不确定与待验证',
    'synthesis.rawFallback': '无法解析为五段结构，显示原始输出。',
    'synthesis.noRun': '尚无综述。选择执行方式后生成。',
    'synthesis.loading': '正在加载综述…',
    'synthesis.history': '历史记录',
    'synthesis.running': '构建 prompt / 等待合成模型 / 解析结果…',
    'synthesis.lockHint': '官网会话综述正在占用该模型；在此期间从 Chorus 向它发送消息会排队等待（最长 10 分钟）。',
    'synthesis.lowSources': '来源少于 2 份，综述的价值可能有限。',
    // Chinese models get Chinese names; others keep English
    'provider.chatgpt': 'ChatGPT',
    'provider.claude': 'Claude',
    'provider.gemini': 'Gemini',
    'provider.deepseek': 'DeepSeek',
    'provider.moonshot': 'Kimi',
    'provider.zai': 'Z.ai',
  },
} as const

type TranslationKey = keyof typeof translations.en
type TranslationValue = string | ((...args: string[]) => string)

export function t(lang: Lang, key: TranslationKey): TranslationValue {
  return (translations[lang] as Record<TranslationKey, TranslationValue>)[key] ?? translations.en[key]
}

export function ts(lang: Lang, key: TranslationKey): string {
  const val = t(lang, key)
  return typeof val === 'string' ? val : ''
}

export function tf(lang: Lang, key: TranslationKey, ...args: string[]): string {
  const val = t(lang, key)
  if (typeof val === 'function') return val(...args)
  return val
}
