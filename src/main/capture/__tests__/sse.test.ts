import { describe, it, expect } from 'vitest'
import { parseSse } from '../adapters/sse'

describe('parseSse', () => {
  it('parses simple data events', () => {
    const events = parseSse('data: hello\n\ndata: world\n\n')
    expect(events.map((event) => event.data)).toEqual(['hello', 'world'])
  })

  it('joins multi-line data with newlines', () => {
    const events = parseSse('data: line 1\ndata: line 2\n\n')
    expect(events[0].data).toBe('line 1\nline 2')
  })

  it('parses event, id and retry fields', () => {
    const events = parseSse('id: 42\nevent: delta\nretry: 1500\ndata: payload\n\n')
    expect(events[0]).toMatchObject({ id: '42', event: 'delta', retry: 1500, data: 'payload' })
  })

  it('ignores comments and unknown fields', () => {
    const events = parseSse(': keepalive\nfoo: bar\ndata: real\n\n')
    expect(events).toHaveLength(1)
    expect(events[0].data).toBe('real')
  })

  it('handles CRLF and CR line endings', () => {
    expect(parseSse('data: a\r\n\r\n').map((event) => event.data)).toEqual(['a'])
    expect(parseSse('data: a\r\rdata: b\r\r').map((event) => event.data)).toEqual(['a', 'b'])
  })

  it('dispatches the final frame without a trailing blank line', () => {
    const events = parseSse('data: tail')
    expect(events).toHaveLength(1)
    expect(events[0].data).toBe('tail')
  })

  it('strips a UTF-8 BOM', () => {
    const events = parseSse('\uFEFFdata: bom\n\n')
    expect(events[0].data).toBe('bom')
  })

  it('preserves [DONE] and empty data frames', () => {
    const events = parseSse('data: [DONE]\n\ndata:\n\n')
    expect(events.map((event) => event.data)).toEqual(['[DONE]', ''])
  })

  it('ignores event-only frames with no data', () => {
    const events = parseSse('event: ping\n\n')
    expect(events).toHaveLength(0)
  })
})
