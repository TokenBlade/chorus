import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { localChatUrl, runLocalExecutor } from '../executors/local'

let server: http.Server
let baseUrl = ''
let lastBody: unknown = null
let mode: 'ok' | 'error' | 'empty' | 'slow' = 'ok'

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      try {
        lastBody = JSON.parse(raw)
      } catch {
        lastBody = null
      }
      if (mode === 'error') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'boom' }))
        return
      }
      if (mode === 'slow') {
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ message: { content: 'late' } }))
        }, 300)
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          message: { role: 'assistant', content: mode === 'empty' ? '' : 'local answer' },
        })
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('local executor', () => {
  it('normalizes the Ollama chat URL', () => {
    expect(localChatUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434/api/chat')
    expect(localChatUrl('http://127.0.0.1:11434/')).toBe('http://127.0.0.1:11434/api/chat')
    expect(localChatUrl('http://127.0.0.1:11434/api/chat')).toBe('http://127.0.0.1:11434/api/chat')
  })

  it('posts the prompt and returns message.content', async () => {
    mode = 'ok'
    const result = await runLocalExecutor({
      endpoint: baseUrl,
      model: 'llama3.1',
      prompt: 'hello local',
    })
    expect(result).toBe('local answer')
    expect(lastBody).toMatchObject({
      model: 'llama3.1',
      stream: false,
      messages: [{ role: 'user', content: 'hello local' }],
    })
  })

  it('maps HTTP errors to a stable code', async () => {
    mode = 'error'
    await expect(
      runLocalExecutor({ endpoint: baseUrl, model: 'm', prompt: 'p' })
    ).rejects.toThrow('LOCAL_HTTP_500')
  })

  it('rejects empty content', async () => {
    mode = 'empty'
    await expect(
      runLocalExecutor({ endpoint: baseUrl, model: 'm', prompt: 'p' })
    ).rejects.toThrow('LOCAL_EMPTY_RESPONSE')
  })

  it('aborts on timeout', async () => {
    mode = 'slow'
    await expect(
      runLocalExecutor({ endpoint: baseUrl, model: 'm', prompt: 'p', timeoutMs: 30 })
    ).rejects.toThrow('LOCAL_TIMEOUT')
  })
})
