import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { personalProfile, personalPlan, connectPersonal } from '../src/personal.ts'
import { origins } from '../src/web.ts'

test('personal startup reuses only the existing dedicated profile and never steals its lock', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-home-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'Library', 'Application Support', 'ChorusV2-Acceptance', 'chrome')
  assert.throws(() => personalProfile(home), /missing/)
  mkdirSync(join(dir, 'Default'), { recursive: true, mode: 0o700 })
  assert.equal(personalProfile(home), dir)
  symlinkSync('host-99999', join(dir, 'SingletonLock'))
  assert.throws(() => personalProfile(home), /profile-in-use/)
  assert.throws(() => personalProfile(home), /profile-in-use/)
  for (const args of [['Claude,Claude', 2], ['Other', 1], ['', 1], ['Claude', 0], ['ChatGPT,Gemini', 1], ['Claude', 31]])
    assert.throws(() => personalPlan(...args), /invalid/)
})

function request(service) {
  return { service, thread: randomUUID(), turn: randomUUID(), request: randomUUID(), operation: 'send',
    attempt: randomUUID(), deadline: Date.now() + 9000, question: 'Short question' }
}

test('one shared context dispatches only explicit targets and preserves a thread on a follow-up', async t => {
  const chrome = await chromium.launch({ channel: 'chrome' })
  t.after(() => chrome.close())
  const context = await chrome.newContext({ serviceWorkers: 'block' })
  const fixtures = {
    Claude: ['<div data-testid="user-menu-button"></div><main data-testid="chat-column"><div data-testid="chat-input" contenteditable="true"></div>',
      '<div data-testid="user-message"><p>Short question</p></div><div data-is-streaming="false" data-testid="assistant-message"><div class="standard-markdown"><p>Claude answer</p></div><div role="toolbar">Actions</div></div>', '/chat/abc'],
    Gemini: ['<div aria-label="Google Account"></div><main><div role="textbox" contenteditable="true"></div>',
      '<section data-test-id="user-query"><div data-testid="user-prompt-content"><p>Short question</p></div></section><section data-test-id="model-response"><div><p>Gemini answer</p></div><div data-testid="chat-response-action-bar">Actions</div></section>', '/app/abc']
  }
  const visited = []
  // Intercept every navigation and subresource. No network requests.
  await context.route('**/*', route => {
    const site = Object.keys(origins).find(key => new URL(route.request().url()).origin === origins[key])
    if (!site || !route.request().isNavigationRequest()) return route.abort()
    visited.push(site)
    if (site === 'ChatGPT') return route.fulfill({ status: 403, body: 'blocked' })
    const [input, reply, url] = fixtures[site]
    return route.fulfill({ contentType: 'text/html', body: input +
      '<button aria-label="Send message">Send</button><article></article></main><script>' +
      'document.querySelector("button").onclick = () => {' +
      'history.replaceState(null,"",' + JSON.stringify(url) + ');' +
      'document.querySelector("[contenteditable]").textContent = "";' +
      'document.querySelector("article").insertAdjacentHTML("beforeend",' + JSON.stringify(reply) + ')}<\/script>' })
  })
  const client = connectPersonal(context, ':memory:', 'Claude,Gemini,ChatGPT', 4)
  t.after(() => client.close())
  const first = request('Claude')
  const results = await Promise.all([first, request('Gemini'), request('ChatGPT')].map(r => client.browser.execute(r)))
  assert.deepEqual(results.map(e => e.answer?.body ?? e.reason), ['Claude answer', 'Gemini answer', 'http-403'])
  const follow = { ...request('Claude'), thread: first.thread, previousRequest: first.request }
  const second = await client.browser.execute(follow)
  assert.equal(second.answer?.url, results[0].answer.url)
  assert.notEqual(second.answer?.message, results[0].answer.message)
  assert.equal((await client.browser.execute(request('Gemini'))).reason, 'limit')
  assert.equal((await client.browser.execute(request('Other'))).reason, 'unavailable')
  assert.deepEqual(visited.sort(), ['ChatGPT','Claude','Gemini'])
})
