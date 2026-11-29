export type SseEvent = {
  event?: string
  id?: string
  retry?: number
  data: string
}

/**
 * Minimal, dependency-free SSE parser (design §7.3).
 *
 * Handles multi-line `data:`, comments, `event:`/`id:`/`retry:`, CRLF/CR/LF,
 * a UTF-8 BOM, `[DONE]` (as ordinary data), and a final frame without a
 * trailing blank line. JSON interpretation is left to provider adapters.
 */
export function parseSse(body: string): SseEvent[] {
  const events: SseEvent[] = []
  if (!body) return events

  const text = body.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n')
  const lines = text.split('\n')

  let eventName: string | undefined
  let eventId: string | undefined
  let retry: number | undefined
  let dataLines: string[] = []

  const dispatch = (): void => {
    if (dataLines.length === 0) {
      eventName = undefined
      eventId = undefined
      retry = undefined
      return
    }
    const event: SseEvent = { data: dataLines.join('\n') }
    if (eventName !== undefined) event.event = eventName
    if (eventId !== undefined) event.id = eventId
    if (retry !== undefined) event.retry = retry
    events.push(event)
    eventName = undefined
    eventId = undefined
    retry = undefined
    dataLines = []
  }

  for (const line of lines) {
    if (line === '') {
      dispatch()
      continue
    }
    if (line.startsWith(':')) continue

    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)

    switch (field) {
      case 'data':
        dataLines.push(value)
        break
      case 'event':
        eventName = value
        break
      case 'id':
        eventId = value
        break
      case 'retry': {
        const parsed = Number(value)
        if (Number.isFinite(parsed)) retry = parsed
        break
      }
      default:
        // Unknown fields are ignored per the SSE spec.
        break
    }
  }

  dispatch()
  return events
}
