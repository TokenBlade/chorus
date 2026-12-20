import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'
import { extract } from '../src/markdown.ts'

let home, browser, page, root
before(async () => {
  home = await mkdtemp(join(tmpdir(), 'chorus-markdown-'))
  browser = await chromium.launch({
    channel: 'chrome', headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
    env: { HOME: home, TMPDIR: home, PATH: process.env.PATH ?? '' }
  })
  page = await browser.newPage({ offline: true, serviceWorkers: 'block' })
  await page.route('**/*', route => route.abort())
  await page.setContent('<base href="https://example.invalid/docs/"><main></main>')
  root = await page.$('main')
})
after(async () => {
  try { await browser?.close() } finally {
    if (home) await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
})

async function read(html) {
  await root.evaluate((node, markup) => { node.innerHTML = markup }, html)
  return page.evaluate(extract, root)
}

test('nested containers preserve inline runs, headings, quotes and raw M2 counters', async () => {
  const result = await read(`<div>开头<strong>重点</strong><div><h2>标题</h2>
    <blockquote><p><em>甲</em><br>乙</p><p>丙</p></blockquote></div>尾段</div><p>END</p>`)
  assert.deepEqual(result, {
    body: '开头**重点**\n\n## 标题\n\n> *甲*\n> 乙\n>\n> 丙\n\n尾段\n\nEND',
    blocks: 2, chars: '开头重点标题\n    甲乙丙尾段END'.length
  })
})

test('nested lists indent continuations by marker width and keep trailing paragraphs', async () => {
  const html = `<ol start="10"><li><p>第一项</p><ul>
    <li>子项<br>续行<ol><li><b>内层</b></li></ol></li><li>次项</li>
    </ul><p>回到第一项</p></li><li value="15">指定</li><li>结束</li></ol>`
  assert.equal((await read(html)).body,
    '10. 第一项\n    - 子项\n      续行\n      1. **内层**\n    - 次项\n\n    回到第一项\n15. 指定\n16. 结束')
})

test('code keeps tabs, trailing spaces, blank lines and longer backtick fences', async () => {
  const code = '\n\t  a  \n\n\n```\n  b\n'
  const html = '<p><code> a </code> 和 <code>`x`</code></p>' +
    '<pre><code class="hljs language-c++ extra"><span>' + code + '</span></code></pre>' +
    '<pre class="language-js">  <code>x<br>  y</code> </pre>'
  assert.equal((await read(html)).body,
    '`  a  ` 和 `` `x` ``\n\n````c++\n' + code + '\n````\n\n```js\n  x\n  y \n```')
})

test('rectangular tables keep wrapped cells, pipes, empty cells, inline markup and breaks', async () => {
  const html = `<div><table><thead><tr><th><p>字段</p></th><th>说明</th></tr></thead>
    <tbody><tr><td><div><strong>A|B</strong></div></td><td>甲<br>乙</td></tr>
    <tr><td></td><td><p>行一</p><p><code>行二</code></p></td></tr></tbody></table></div>`
  assert.equal((await read(html)).body,
    '| 字段 | 说明 |\n| --- | --- |\n| **A\\|B** | 甲<br>乙 |\n|  | 行一<br>`行二` |')
})

test('link destinations survive block boundaries and Markdown punctuation', async () => {
  const html = '<a href="../a(b)"><div>第一段</div><p><i>第二段</i></p></a>' +
    '<p>另见 <a href="https://example.invalid/x">[注]</a>。</p>'
  const url = '(https://example.invalid/a%28b%29)'
  assert.equal((await read(html)).body,
    '[第一段]' + url + '\n\n[*第二段*]' + url + '\n\n另见 [\\[注\\]](https://example.invalid/x)。')
})

const annotation = '<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math>'
const katex = '<span class="katex"><span class="katex-mathml">' + annotation +
  '</span><span class="katex-html" aria-hidden="true">重复渲染</span></span>'

test('KaTeX and data-math use one TeX source without swallowing adjacent formulas or long tails', async () => {
  const tail = '重复段落'.repeat(4000) + 'END'
  const html = '<p>开始 ' + katex + ' 与 ' + annotation + '。</p>' +
    '<span class="katex-display">' + katex + '</span>' +
    '<div class="math-block" data-math="y+1"><span class="katex-html">预览</span></div>' +
    '<p>' + tail + '</p>'
  const expected = '开始 $x^2$ 与 $x^2$。\n\n$$x^2$$\n\n$$y+1$$\n\n'
  const { body } = await read(html)
  assert.equal(body.slice(0, expected.length), expected)
  assert.ok(body.slice(expected.length) === tail)
})

test('unknown or damaged structures invalidate the whole answer, even after valid content', async () => {
  for (const bad of [
    '无包装尾文', '<div><aside>尾段</aside></div>', '<p>甲<widget>乙</widget></p>', '<p></p>',
    '<ul><li>项</li>漏段</ul>', '<ol></ol>', '<ol><li></li></ol>',
    '<pre>无代码</pre>', '<pre><code>a</code><code>b</code></pre>', '<pre><code>a</code>尾段</pre>',
    '<pre><code><button>复制</button></code></pre>', '<pre><code></code></pre>',
    '<table></table>', '<table><tr></tr></table>', '<table><tr><th>A</th></tr><tr><td>B</td><td>C</td></tr></table>',
    '<table><caption>遗漏</caption><tr><td>A</td></tr></table>', '<table><tr><td colspan="2">A</td></tr></table>',
    '<span data-math="">残缺</span>', '<span class="katex">无源码</span>', '<math><mi>x</mi></math>',
    '<span class="katex">' + annotation + annotation + '</span>', '<div data-math="x"><p>遗漏</p></div>',
    '<span class="katex">' + annotation + '尾文</span>', '<span class="katex">' + annotation + '<span>尾文</span></span>'
  ]) await assert.rejects(read('<p>首段</p>' + bad + '<p>END</p>'), /page.evaluate: Error:/, bad)
})

test('missing and unsafe URLs fail inside nested blocks too', async () => {
  for (const href of ['', 'href=" "', 'href="javascript:alert(1)"', 'href="data:text/plain,x"',
    'href="file:///tmp/x"', 'href="https://user:pw@example.invalid/"', 'href="https://["'])
    await assert.rejects(read(`<blockquote><ul><li><a ${href}>链接</a></li></ul></blockquote>`), /URL/, href)
})
