import { describe, it, expect } from 'vitest'
import {
  buildMapPrompt,
  buildSynthesisPrompt,
  computeCitationCoverage,
  estimateTokens,
  labelSources,
  parseSynthesisOutput,
  seededShuffle,
  selectStrategy,
} from '../prompt'
import type { ProviderMessageView } from '../../types/capture'

function message(id: string, provider: ProviderMessageView['provider'], text: string): ProviderMessageView {
  return {
    id,
    provider,
    role: 'assistant',
    contentMarkdown: text,
    contentHash: id,
    captureSource: 'wire_sse',
    capturedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('estimateTokens', () => {
  it('uses chars/3 with ceil and handles empty input', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abc')).toBe(1)
    expect(estimateTokens('abcd')).toBe(2)
    expect(estimateTokens('你好世界')).toBe(2)
  })
})

describe('seededShuffle', () => {
  it('is deterministic for a seed and does not mutate the input', () => {
    const input = [1, 2, 3, 4, 5, 6]
    const first = seededShuffle(input, 42)
    const second = seededShuffle(input, 42)
    expect(first).toEqual(second)
    expect(input).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('generally changes order for different seeds', () => {
    const input = Array.from({ length: 20 }, (_, i) => i)
    expect(seededShuffle(input, 1)).not.toEqual(seededShuffle(input, 2))
  })
})

describe('labelSources', () => {
  const messages = [
    message('m1', 'chatgpt', 'one'),
    message('m2', 'claude', 'two'),
    message('m3', 'claude', 'three'),
  ]

  it('assigns unique anonymous labels after shuffling', () => {
    const sources = labelSources(messages, 7, true)
    expect(sources.map((source) => source.label).sort()).toEqual(['A', 'B', 'C'])
    expect(new Set(sources.map((source) => source.messageId)).size).toBe(3)
  })

  it('uses real provider names with suffixes and defaults to anonymized', () => {
    const sources = labelSources(messages, 7, false)
    expect(sources.filter((source) => source.label.startsWith('Claude'))).toHaveLength(2)
    expect(sources.map((source) => source.label)).toContain('ChatGPT')
    expect(new Set(sources.map((source) => source.label)).size).toBe(3)
  })
})

describe('buildSynthesisPrompt', () => {
  it('includes the question, every labeled answer and mode constraints', () => {
    const sources = labelSources(
      [message('m1', 'chatgpt', 'alpha answer'), message('m2', 'claude', 'beta answer')],
      1,
      true
    )
    const balanced = buildSynthesisPrompt({ question: 'What is X?', sources, mode: 'balanced' })
    expect(balanced).toContain('What is X?')
    expect(balanced).toContain('alpha answer')
    expect(balanced).toContain('beta answer')
    expect(balanced).toContain('## 4. 综合回答')
    expect(balanced).toContain('不要编造引用')

    expect(buildSynthesisPrompt({ question: 'Q', sources, mode: 'concise' })).toContain('最多 5 条')
    expect(buildSynthesisPrompt({ question: 'Q', sources, mode: 'critical' })).toContain('证据强度不足')

    const map = buildMapPrompt(sources[0])
    expect(map).toContain(`[${sources[0].label}]`)
    expect(map).toContain('关键主张')
  })
})

describe('parseSynthesisOutput', () => {
  const markdown = `## 1. 共识
多数回答认为 A 成立。[A][B]

## 2. 分歧
在 B 上存在冲突。[A]

## 3. 各模型独有洞见
只有 C 提到了 D。[C]

## 4. 综合回答
最终结论是 E。[A][C]

第二段没有引用。

## 5. 不确定与待验证
仍需验证 F。
`

  it('parses all five Chinese sections and computes citation coverage', () => {
    const parsed = parseSynthesisOutput(markdown, ['A', 'B', 'C'])
    expect(parsed.consensus).toContain('多数回答')
    expect(parsed.disagreements).toContain('冲突')
    expect(parsed.uniqueInsights).toContain('只有 C')
    expect(parsed.finalAnswer).toContain('最终结论')
    expect(parsed.uncertainties).toContain('仍需验证')
    expect(parsed.citationCoverage).toBe(0.5)
    expect(parsed.rawMarkdown).toBe(markdown)
  })

  it('parses English headings', () => {
    const parsed = parseSynthesisOutput(
      `## Consensus\nsame [A]\n\n## Disagreements\nnone\n\n## Unique insights\nidea [B]\n\n## Final answer\nanswer [A]\n\n## Uncertainties\nmaybe\n`,
      ['A', 'B']
    )
    expect(parsed.consensus).toBe('same [A]')
    expect(parsed.finalAnswer).toBe('answer [A]')
  })

  it('ignores headings inside fenced code blocks', () => {
    const md = `## 4. 综合回答
answer [A]

\`\`\`markdown
## 2. 分歧
this is example code, not a section
\`\`\`
`
    const parsed = parseSynthesisOutput(md, ['A'])
    expect(parsed.finalAnswer).toContain('answer [A]')
    expect(parsed.disagreements).toBe('')
  })

  it('keeps raw markdown when no known headings exist', () => {
    const parsed = parseSynthesisOutput('just a plain markdown answer with [A]')
    expect(parsed.finalAnswer).toBe('')
    expect(parsed.rawMarkdown).toBe('just a plain markdown answer with [A]')
    expect(parsed.citationCoverage).toBe(0)
  })
})

describe('computeCitationCoverage', () => {
  it('handles empty answers, real-name labels and partial coverage', () => {
    expect(computeCitationCoverage('', ['A'])).toBe(0)
    expect(computeCitationCoverage('one [Claude]\n\ntwo', ['Claude', 'ChatGPT'])).toBe(0.5)
    expect(computeCitationCoverage('one [A]\n\ntwo [B]', ['A', 'B'])).toBe(1)
  })
})

describe('selectStrategy', () => {
  it('switches to map_reduce above 60% of the budget', () => {
    expect(selectStrategy(100, 1000)).toBe('single_pass')
    expect(selectStrategy(600, 1000)).toBe('single_pass')
    expect(selectStrategy(601, 1000)).toBe('map_reduce')
    expect(selectStrategy(1, 0)).toBe('single_pass')
  })
})
