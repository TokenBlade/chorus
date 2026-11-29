export type LocalExecutorInput = {
  endpoint: string
  model: string
  prompt: string
  timeoutMs?: number
}

export function localChatUrl(endpoint: string): string {
  const base = endpoint.trim().replace(/\/+$/, '')
  if (!base) throw new Error('LOCAL_ENDPOINT_EMPTY')
  if (base.endsWith('/api/chat')) return base
  return `${base}/api/chat`
}

/**
 * Ollama-compatible local executor (design §9.4). No npm dependency; Node fetch.
 */
export async function runLocalExecutor(input: LocalExecutorInput): Promise<string> {
  const url = localChatUrl(input.endpoint)
  const controller = new AbortController()
  const timeoutMs = input.timeoutMs ?? 120_000
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: input.prompt }],
        stream: false,
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`LOCAL_HTTP_${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`)
    }

    const data = (await response.json()) as {
      message?: { content?: unknown }
      response?: unknown
    }
    const content = data.message?.content ?? data.response
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('LOCAL_EMPTY_RESPONSE')
    }
    return content
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`LOCAL_TIMEOUT after ${timeoutMs}ms`)
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}
