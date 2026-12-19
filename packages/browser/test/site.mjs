import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'

export const expected = [
  '中文索引，重复，重复。',
  '```js\nif (ok) {\n    run()\n}\n```',
  '| 列 | 值 |\n| --- | --- |\n| 键 | 42 |',
  '[说明](https://example.invalid/index)',
  '公式 $x^2 + y^2$ 结束',
  'END-完整'
].join('\n\n')

const markup = [
  '<p>中文索引，重复，重复。</p>',
  '<pre><code class="language-js">if (ok) {\n    run()\n}</code></pre>',
  '<table><thead><tr><th>列</th><th>值</th></tr></thead><tbody><tr><td>键</td><td>42</td></tr></tbody></table>',
  '<p><a href="https://example.invalid/index">说明</a></p>',
  '<p>公式 <span data-math="x^2 + y^2">visual preview</span> 结束</p>',
  '<p>END-完整</p>'
]

function render({ service, thread, request }) {
  const a = service === 'A'
  return `<!doctype html><meta charset=utf-8><title>Local ${service}</title>
  <main data-thread="${thread}" data-service="${service}">
  ${a ? '<form><textarea></textarea><button>Send</button></form><section></section>'
      : '<aside><div contenteditable="true"></div><button>Ask</button></aside><ol></ol>'}
  </main><script>
  const service = '${service}', thread = '${thread}', request = '${request}'
  const a = service === 'A'
  const main = document.querySelector('main')
  function mount(id, question, message) {
    const row = document.createElement(a ? 'article' : 'li')
    row.dataset.request = id
    row.dataset.message = message
    row.dataset.thread = thread
    row.innerHTML = a ? '<blockquote></blockquote><div class="reply"></div>'
      : '<header><span></span></header><section><output></output></section>'
    row.querySelector(a ? 'blockquote' : 'header span').textContent = question
    main.querySelector(a ? 'section' : 'ol').append(row)
    return row
  }
  function paint(row, parts, state) {
    row.querySelector(a ? '.reply' : 'output').innerHTML = parts.join('')
    row.dataset.state = state
  }
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function submit(event) {
    event.preventDefault()
    const question = a ? main.querySelector('textarea').value : main.querySelector('[contenteditable]').innerText
    const result = await fetch('/submit',{ method:'POST', body:JSON.stringify({service,thread,request,question}) })
    const { mode, ms, parts, message, previous } = await result.json()
    if (previous) {
      const older = mount(previous.request, previous.question, previous.message)
      const oldParts = mode === 'old' ? ['<p>旧答-STALE</p>'] : parts
      paint(older, oldParts, 'done')
      older.dataset.blocks = oldParts.length
      older.dataset.chars = older.querySelector(a ? '.reply' : 'output').textContent.length
    }
    const row = mount(request, question, message)
    const original = document.createElement('div')
    original.innerHTML = parts.join('')
    row.dataset.chars = original.textContent.length
    row.dataset.blocks = parts.length
    paint(row, parts.slice(0,1), 'writing')
    if (mode === 'wrong') row.dataset.thread = 'wrong-thread'
    if (mode === 'timeout' || mode === 'closed') return
    if (mode === 'missing') row.removeAttribute('data-chars')
    if (mode === 'semantic' || mode === 'continue' || mode === 'mixed') {
      if (mode === 'mixed') row.insertAdjacentHTML('beforeend', '<button>Choose a plan</button>')
      const button = document.createElement('button')
      button.dataset.action = mode === 'mixed' ? 'continue' : mode
      button.innerText = button.dataset.action === 'continue' ? 'Continue generating' : 'Choose a plan'
      row.append(button)
      row.dataset.state = 'input'
      await new Promise(resolve => button.onclick = async () => {
        await fetch('/action', {method:'POST', body:JSON.stringify({service,request,mode})})
        row.dataset.state = 'writing'
        button.remove()
        resolve()
      })
    }
    await pause(ms)
    if (mode === 'stream') {
      for (let i=2;i<=parts.length;i++) {
        paint(row,parts.slice(0,i),'writing')
        await pause(90)
      }
    }
    paint(row, parts, 'done')
    if (mode === 'short') {
      await pause(50)
      paint(row, [...parts.slice(0,-1),'<p>END</p>'], 'done')
    }
    if (mode === 'shrink') {
      await pause(50)
      paint(row, parts.slice(0,-1), 'done')
    }
    if (mode === 'old' && previous) {
      // A stale repaint deliberately becomes the last answer in the DOM.
      row.parentElement.append(row.parentElement.firstElementChild)
    }
  }
  if (a) main.querySelector('form').onsubmit = submit
  else main.querySelector('button').onclick = submit
  </script>`
}

// Only synthetic loopback pages. The server records actual form submissions,
// separate continuation clicks and the previous exchange on this thread.
export async function site() {
  const submissions = [], actions = []
  const scenarios = new Map()
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'GET') {
      const params = Object.fromEntries(url.searchParams)
      if (url.pathname !== '/chat' || !['A','B'].includes(params.service) ||
          ![params.thread, params.request].every(id => /^[a-f0-9-]{36}$/.test(id))) {
        res.writeHead(404).end()
        return
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      return res.end(render(params))
    }
    let raw = ''
    for await (const chunk of req) raw += chunk
    let input
    try { input = JSON.parse(raw) } catch { return res.writeHead(400).end() }
    if (url.pathname === '/action') {
      actions.push(input)
      await new Promise(resolve => setTimeout(resolve, 150))
      return res.end()
    }
    if (url.pathname !== '/submit') return res.writeHead(404).end()
    const previous = submissions.findLast(x => x.service === input.service && x.thread === input.thread)
    const message = randomUUID()
    const { mode = 'normal', ms = 20 } = scenarios.get(input.service) ?? {}
    submissions.push({ ...input, message, at: Date.now() })
    const parts = [...markup]
    if (input.service === 'B')
      parts[4] = '<p>公式 <math><semantics><annotation encoding="application/x-tex">x^2 + y^2</annotation></semantics></math> 结束</p>'
    const marker = scenarios.get(input.service)?.marker
    if (marker && /^[A-Z]+_[a-f0-9]{12}$/.test(marker)) parts.unshift('<p>' + marker + '</p>')
    res.end(JSON.stringify({ mode, ms, parts, message, previous }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    submissions, actions, scenarios,
    async close() {
      const stopped = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await stopped
    }
  }
}
