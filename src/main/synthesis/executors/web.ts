import type { Page } from 'playwright'
import type { ProviderName } from '../../types/provider'
import type { LlmAdapter } from '../../adapters/baseAdapter'
import { createChatGPTAdapter } from '../../adapters/chatgptAdapter'
import { createClaudeAdapter } from '../../adapters/claudeAdapter'
import { createGeminiAdapter } from '../../adapters/geminiAdapter'
import { acquireProviderLock, createDedicatedPage } from '../../services/browserSessionManager'
import { excludePageFromCapture } from '../../capture/recorder'

/** Web synthesis is limited to the long-context providers from design §9.4. */
export const WEB_SYNTHESIZER_PROVIDERS: ProviderName[] = ['chatgpt', 'claude', 'gemini']

type WebAdapterFactory = (pageResolver: () => Page) => LlmAdapter

const FACTORIES: Partial<Record<ProviderName, WebAdapterFactory>> = {
  chatgpt: createChatGPTAdapter,
  claude: createClaudeAdapter,
  gemini: createGeminiAdapter,
}

export type WebExecutorInput = {
  provider: ProviderName
  prompt: string
  timeoutMs?: number
  keepTab?: boolean
}

export async function runWebExecutor(input: WebExecutorInput): Promise<string> {
  const factory = FACTORIES[input.provider]
  if (!factory) throw new Error('UNSUPPORTED_SYNTHESIZER')

  const timeoutMs = input.timeoutMs ?? 600_000
  const release = await acquireProviderLock(input.provider)
  let page: Page | null = null
  let keep = false

  try {
    page = await createDedicatedPage(input.provider)
    // Never archive synthesis prompts/answers as a normal provider capture.
    excludePageFromCapture(page)
    const adapter = factory(() => {
      if (!page) throw new Error('SYNTHESIS_PAGE_CLOSED')
      return page
    })

    try {
      await adapter.ensureReady()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/login|auth/i.test(message)) throw new Error('AUTH_REQUIRED')
      throw err
    }

    await adapter.navigateToNewChat()
    await adapter.sendPrompt(input.prompt)

    // Design §9.4 step 6: if completion waiting times out, still try the DOM
    // extraction before failing — the answer may already be fully rendered.
    let waitError: unknown = null
    try {
      await adapter.waitForCompletion(timeoutMs)
    } catch (err) {
      waitError = err
    }

    let text = ''
    try {
      const result = await adapter.extractLatestResponse()
      text = result.text
    } catch {
      text = ''
    }

    if (!text.trim()) {
      if (waitError) throw waitError
      throw new Error('SYNTHESIS_EMPTY_RESPONSE')
    }
    keep = input.keepTab === true
    return text
  } finally {
    if (page && !keep) {
      await page.close().catch(() => {})
    }
    release()
  }
}
