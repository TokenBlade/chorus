import type { ProviderName } from '../types/provider'
import type { LabeledSource, SynthesisMode, SynthesisOutput, SynthesisStrategy } from '../types/synthesis'
import type { ProviderMessageView } from '../types/capture'

const PROVIDER_DISPLAY_NAMES: Record<ProviderName, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  deepseek: 'DeepSeek',
  moonshot: 'Kimi',
  zai: 'Z.AI',
}

/** Rough token estimate for mixed Chinese/English (design §9.5). */
export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 3)
}

/** Deterministic PRNG so a stored seed reproduces the exact source order. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seededShuffle<T>(items: T[], seed: number): T[] {
  const copy = [...items]
  const random = mulberry32(seed)
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function anonymousLabel(index: number): string {
  if (index < 26) return String.fromCharCode(65 + index)
  return `A${index - 25}`
}

/**
 * Shuffle, then assign citation labels. Anonymous labels are unique; with
 * `anonymize=false` the real provider name is used (with -2/-3 suffixes when a
 * provider contributes multiple sources, so citations stay unambiguous).
 */
export function labelSources(
  messages: ProviderMessageView[],
  seed: number,
  anonymize = true
): LabeledSource[] {
  const shuffled = seededShuffle(messages, seed)
  const used = new Map<string, number>()

  return shuffled.map((message, index) => {
    let label: string
    if (anonymize) {
      label = anonymousLabel(index)
    } else {
      const base = PROVIDER_DISPLAY_NAMES[message.provider] ?? message.provider
      const count = (used.get(base) ?? 0) + 1
      used.set(base, count)
      label = count === 1 ? base : `${base}-${count}`
    }

    return {
      label,
      provider: message.provider,
      messageId: message.id,
      text: message.contentMarkdown,
      threadUrl: message.threadUrl,
    }
  })
}

function modeAddendum(mode: SynthesisMode): string {
  if (mode === 'concise') {
    return '\n- 输出尽量简洁：共识最多 5 条，综合回答控制在 800 字以内。'
  }
  if (mode === 'critical') {
    return '\n- 对证据薄弱或只有单一来源支持的结论，明确指出其证据强度不足。'
  }
  return ''
}

/** Full prompt for the design 附录 A template. */
export function buildSynthesisPrompt(input: {
  question: string
  sources: LabeledSource[]
  mode: SynthesisMode
}): string {
  const labelHint = input.sources.map((source) => source.label).join('、')
  const answers = input.sources
    .map((source) => `回答 ${source.label}：\n${source.text}`)
    .join('\n\n')

  return `你是一名严谨的综合分析师。下面是同一个问题在多个 AI 模型上的回答，已用 ${labelHint} 标注，顺序随机。

问题：
${input.question}

${answers}

请完成以下任务，并使用 Markdown 输出：

## 1. 共识
列出多数回答一致的关键结论。每条后用 [${input.sources[0]?.label ?? 'A'}] 这类标签标注来源。

## 2. 分歧
列出回答之间明显冲突的点，说明各方立场和依据。没有分歧时写“无明显分歧”。

## 3. 各模型独有洞见
只列出仅由一个回答提出、但值得保留的有效观点。标注来源。

## 4. 综合回答
写一份融合上述优点的最终回答。要求：
- 结构清晰，先结论后论据；
- 每个关键论断后用 [标签] 标注来源；
- 不要简单拼接，要合并重复、消解冲突；
- 不要引入原始回答中不存在的事实；
- 无法确认的内容明确标注“不确定”。

## 5. 不确定与待验证
列出仍需查证的事实、假设或分歧。

约束：
- 不要编造引用；
- 不要因为某个回答更长就认为它更正确；
- 如果来源不足以支持结论，直接说明。${modeAddendum(input.mode)}
`
}

/** First pass prompt for map-reduce: one file of evidence per source. */
export function buildMapPrompt(source: LabeledSource): string {
  return `请阅读下面这一份回答，并提取一份供后续综合使用的证据摘要。

回答标签：${source.label}

回答内容：
${source.text}

请用 Markdown 输出：
1. 关键主张（逐条，保留限定条件）
2. 独有洞见（仅此回答提出、值得保留的观点）
3. 事实与数字（如有）
4. 不确定或可能出错之处

只提取原文存在的内容，不要补充外部事实，不要少于 80 字、不要超过原文的核心信息。引用标签固定为 [${source.label}]。
`
}

type SectionKey = 'consensus' | 'disagreements' | 'uniqueInsights' | 'finalAnswer' | 'uncertainties'

function classifyHeading(raw: string): SectionKey | null {
  const heading = raw.trim().toLowerCase().replace(/[：:]/g, '')
  if (heading.includes('共识') || heading.includes('consensus')) return 'consensus'
  if (heading.includes('分歧') || heading.includes('disagreement')) return 'disagreements'
  if (heading.includes('独有洞见') || heading.includes('unique insight')) return 'uniqueInsights'
  if (
    heading.includes('综合回答') ||
    heading.includes('final answer') ||
    heading.includes('synthesis')
  ) {
    return 'finalAnswer'
  }
  if (
    heading.includes('不确定') ||
    heading.includes('待验证') ||
    heading.includes('uncertain')
  ) {
    return 'uncertainties'
  }
  return null
}

/**
 * Parses the fixed five-section output. If no recognized heading exists, the
 * raw markdown is preserved and fields stay empty so the UI can show the source.
 */
export function parseSynthesisOutput(markdown: string, labels: string[] = []): SynthesisOutput {
  const output: SynthesisOutput = {
    consensus: '',
    disagreements: '',
    uniqueInsights: '',
    finalAnswer: '',
    uncertainties: '',
    citationCoverage: 0,
    rawMarkdown: markdown,
  }
  if (!markdown.trim()) return output

  const headings: Array<{ key: SectionKey; start: number; contentStart: number }> = []
  const lines = markdown.split('\n')
  let offset = 0
  let inFence = false
  for (const line of lines) {
    const lineStart = offset
    offset += line.length + 1
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^(#{1,4})\s*(.+?)\s*$/.exec(line)
    if (!match) continue
    const key = classifyHeading(match[2])
    if (!key) continue
    headings.push({ key, start: lineStart, contentStart: lineStart + line.length })
  }

  if (headings.length === 0) return output

  for (let i = 0; i < headings.length; i++) {
    const current = headings[i]
    const end = i + 1 < headings.length ? headings[i + 1].start : markdown.length
    const content = markdown.slice(current.contentStart, end).trim()
    if (!output[current.key]) output[current.key] = content
  }

  output.citationCoverage = computeCitationCoverage(
    output.finalAnswer,
    labels.length > 0 ? labels : ['A', 'B', 'C', 'D', 'E', 'F']
  )
  return output
}

/** Percentage of paragraphs in the final answer that carry at least one citation. */
export function computeCitationCoverage(finalAnswer: string, labels: string[]): number {
  if (!finalAnswer.trim()) return 0
  const paragraphs = finalAnswer
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  if (paragraphs.length === 0) return 0

  const escaped = labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (escaped.length === 0) return 0
  const citation = new RegExp(`\\[(?:${escaped.join('|')})\\]`)

  const cited = paragraphs.filter((paragraph) => citation.test(paragraph)).length
  return Math.round((cited / paragraphs.length) * 1000) / 1000
}

export function selectStrategy(totalTokens: number, maxInputTokens: number): SynthesisStrategy {
  if (!Number.isFinite(maxInputTokens) || maxInputTokens <= 0) return 'single_pass'
  return totalTokens > maxInputTokens * 0.6 ? 'map_reduce' : 'single_pass'
}
