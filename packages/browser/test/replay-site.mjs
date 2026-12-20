import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

// A failure action, deliberately inside the row but outside the answer.
const retry = '<button aria-label="Retry">重试</button>'

// Keep the pages independent of layouts.ts. A selector regression should break
// the replay, not silently change both the page and its consumer.
const pages = {
  ChatGPT: {
    home: '/', thread: '/c/',
    blocked: '<div role="dialog" aria-label="Verification required">请完成验证</div>',
    composer: (variant, button) => variant
      ? `<div id="prompt-textarea" contenteditable="true" role="textbox"></div>${button('aria-label="Send prompt"')}`
      : `<textarea id="prompt-textarea"></textarea>${button('data-testid="send-button"')}`,
    stop: variant => variant ? '<button aria-label="Stop generating">停止</button>' : '<button data-testid="stop-button">停止</button>',
    history: rows => `<section id="thread">${rows}</section>`,
    user: (id, text) => `<article data-message-author-role="user" data-message-id="${id}">
      <div class="whitespace-pre-wrap">${text}</div></article>`,
    assistant(id, body, status, variant) {
      const action = variant ? 'aria-label="Regenerate"' : 'data-testid="regenerate-turn-action-button"'
      const controls = status === 'done' ? `<button ${action}>重新生成</button>` : status === 'failed' ? retry : ''
      return `<article data-message-author-role="assistant" data-message-id="${id}">
        <div class="markdown">${body}</div>${controls}</article>`
    }
  },
  Claude: {
    home: '/new', thread: '/chat/',
    blocked: '<aside role="alertdialog" aria-label="Verify your account">请验证账号</aside>',
    composer: (variant, button) => `<fieldset><div class="ProseMirror" role="textbox" contenteditable="true"></div>
      ${button(variant ? 'aria-label="Send message"' : 'aria-label="Send Message"')}</fieldset>`,
    stop: variant => `<button aria-label="${variant ? 'Stop response' : 'Stop Response'}">停止</button>`,
    history: rows => `<div role="log">${rows}</div>`,
    user: (id, text) => `<div data-testid="user-message" data-uuid="${id}">
      <p class="user-message-content">${text}</p></div>`,
    assistant: (id, body, status, variant) => `<div data-testid="assistant-message" data-uuid="${id}">
      <section ${status === 'failed' ? '' : `data-is-streaming="${status === 'writing'}"`}>
      <div ${variant ? 'class="font-claude-message"' : 'data-testid="chat-message-content"'}>${body}</div>
      </section>${status === 'failed' ? retry : ''}</div>`
  },
  Gemini: {
    home: '/app', thread: '/app/',
    blocked: '<form aria-label="Verify your identity">请验证身份</form>',
    composer: (variant, button) => variant
      ? `<rich-textarea><textarea></textarea></rich-textarea>${button('class="send-button"')}`
      : `<rich-textarea><div class="ql-editor" role="textbox" contenteditable="true"></div></rich-textarea>
        ${button('aria-label="Send message"')}`,
    stop: variant => `<button aria-label="${variant ? 'Stop generating' : 'Stop response'}">停止</button>`,
    history: rows => `<chat-history>${rows}</chat-history>`,
    user: (id, text) => `<user-query id="${id}"><div class="query-text">${text}</div></user-query>`,
    assistant(id, body, status, variant) {
      const content = variant ? `<div class="model-response-text">${body}</div>` : `<message-content>${body}</message-content>`
      const action = variant ? 'Regenerate' : 'Regenerate response'
      const controls = status === 'done' ? `<button aria-label="${action}">重新生成</button>` : status === 'failed' ? retry : ''
      return `<model-response id="${id}">${content}${controls}</model-response>`
    }
  }
}

function escapeText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function answer(marker) {
  return `<p>索引示例</p><p>${escapeText(marker)}</p>
    <pre><code class="language-js">if (ok) {\n    run()\n}</code></pre>
    <table><thead><tr><th>列</th><th>值</th></tr></thead><tbody><tr><td>键</td><td>42</td></tr></tbody></table>
    <p><a href="/guide">说明</a> 公式 <span data-math="x^2 + y^2">预览</span></p>
    <p>END-完整</p>`
}

// Render from server time so reopening during generation or repair keeps the
// original IDs and deadline. Only the visible portion is sent to the browser.
function transcript(page, turns, variant, now) {
  let refresh = null
  let streaming = false
  const rows = turns.map(turn => {
    const { user, question, replies, marker, mode, middle, ready } = turn
    const remaining = ready - now
    const writing = remaining > 0
    const repairing = mode === 'repair' && !writing && remaining + 200 > 0
    if (writing || repairing) {
      const delay = now < middle ? middle - now : repairing ? remaining + 200 : remaining
      refresh = Math.min(refresh ?? delay, delay)
    }
    streaming ||= writing
    let body
    if (now < middle) body = '<p>索引</p>'
    else if (writing || mode === 'truncated') body = '<p>索引示例</p>'
    else if (mode === 'malformed' || repairing) body = '<figure>无法解析的图表</figure>'
    else body = answer(marker)
    const status = writing ? 'writing' : mode === 'truncated' ? 'failed' : 'done'
    return page.user(user, escapeText(question)) +
      replies.map(id => page.assistant(id, body, status, variant)).join('')
  }).join('')
  return { html: page.history(rows) + (streaming ? page.stop(variant) : ''), refresh }
}

function documentHtml(service, page, mode, state) {
  const title = `<!doctype html><meta charset="utf-8"><title>Local ${service}</title>`
  if (mode === 'blocked') return title + page.blocked
  const button = attributes => `<button ${attributes}>发送</button>`.repeat(mode === 'ambiguous' ? 2 : 1)
  return `${title}<style>
    main > :first-child, user-query, model-response, message-content { display:block; min-height:1em }
    [contenteditable], .whitespace-pre-wrap, .user-message-content, .query-text { white-space:pre-wrap; min-height:2em }
  </style>
  <main>${state.html}</main>
  <form>${page.composer(mode === 'variant', button)}</form>
  <script>
    const main = document.querySelector('main')
    const form = document.querySelector('form')
    const editor = form.querySelector('textarea, [contenteditable]')
    let timer
    function schedule(ms) {
      clearTimeout(timer)
      if (ms !== null) timer = setTimeout(() => update({ method: 'GET' }), ms)
    }
    async function update(options) {
      const response = await fetch(location.pathname + '?messages', options)
      if (!response.ok) throw new Error('Conversation unavailable')
      const { html, path, refresh } = await response.json()
      main.innerHTML = html
      if (path !== location.pathname) history.pushState(null, '', path)
      schedule(refresh)
    }
    form.onsubmit = event => {
      event.preventDefault()
      const body = editor.isContentEditable ? editor.innerText : editor.value
      if (!body.trim()) return
      if (editor.isContentEditable) editor.replaceChildren()
      else editor.value = ''
      update({ method: 'POST', body })
    }
    window.onpopstate = () => location.reload()
    schedule(${state.refresh})
  </script>`
}

function serverFor(service, page, scenarios, submissions) {
  const threads = new Map()
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'")
    const url = new URL(req.url, 'http://127.0.0.1')
    let path = url.pathname
    const turns = path === page.home ? [] : threads.get(path)
    if (!turns) return res.writeHead(404).end()

    const { mode = 'normal', ms = 80, marker = service } = scenarios.get(service) ?? {}
    if (req.method === 'POST' && url.search === '?messages') {
      req.setEncoding('utf8')
      let question = ''
      try {
        for await (const chunk of req) question += chunk
      } catch { return res.destroy() }
      if (!question.trim()) return res.writeHead(400).end()
      const at = Date.now()
      if (path === page.home || mode === 'wrong-thread') path = page.thread + randomUUID()
      submissions.push({ service, question, at, thread: path })
      const previous = turns.at(-1)
      const replies = mode === 'stale' ? previous?.replies.slice(0, 1) ?? []
        : mode === 'duplicate' ? [randomUUID(), randomUUID()] : [randomUUID()]
      const turn = { user: randomUUID(), question, replies, mode, middle: at + Math.floor(ms / 2), ready: at + ms,
        marker: mode === 'stale' && previous ? previous.marker : marker }
      threads.set(path, [...turns, turn])
    } else if (req.method !== 'GET') return res.writeHead(405).end()

    const state = transcript(page, threads.get(path) ?? turns, mode === 'variant', Date.now())
    if (url.search === '?messages') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      return res.end(JSON.stringify({ ...state, path }))
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(documentHtml(service, page, mode, state))
  })
}

export async function replaySite() {
  const origins = {}, scenarios = new Map(), submissions = [], servers = []
  async function close() {
    await Promise.all(servers.map(async server => {
      if (!server.listening) return
      const stopped = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await stopped
    }))
  }
  try {
    for (const [service, page] of Object.entries(pages)) {
      const server = serverFor(service, page, scenarios, submissions)
      servers.push(server)
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      origins[service] = 'http://127.0.0.1:' + server.address().port
    }
    return { origins, scenarios, submissions, close }
  } catch (error) {
    await close()
    throw error
  }
}
