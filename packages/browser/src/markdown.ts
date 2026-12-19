// Runs in Chrome. Preserve whitespace inside code. As in V1, prefer the
// original data-math or TeX annotation over visual math glyphs.
export function extract(root: Element) {
  function inline(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof Element)) throw new Error('Unknown node')
    const tex = node.getAttribute('data-math') ?? (node.localName === 'math'
      ? node.querySelector('annotation[encoding="application/x-tex"]')?.textContent : null)
    if (tex) return '$' + tex + '$'
    const content = () => Array.from(node.childNodes, inline).join('')
    switch (node.tagName.toLowerCase()) {
      case 'a': {
        const url = new URL(node.getAttribute('href') ?? '', location.href)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          throw new Error('Unsupported URL')
        return '[' + content() + '](' + url.href + ')'
      }
      case 'p': case 'th': case 'td': case 'span': return content()
      case 'br': return '\n'
      default: throw new Error('Unknown inline')
    }
  }
  if (Array.from(root.childNodes).some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
    throw new Error('Unwrapped text')
  const blocks = Array.from(root.children, element => {
    if (element instanceof HTMLPreElement) {
      const code = element.querySelector('code')
      if (!code) throw new Error('No code')
      const text = code.textContent
      const fence = '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), m => m[0].length + 1)))
      return fence + code.className.replace(/^language-/, '') + '\n' + text + '\n' + fence
    }
    if (element instanceof HTMLTableElement) {
      const rows = Array.from(element.rows)
      if (!rows[0]) throw new Error('Missing table')
      const lines = rows.map(row =>
        '| ' + Array.from(row.cells, cell => inline(cell).replaceAll('|', '\\|')).join(' | ') + ' |')
      lines.splice(1, 0, '|' + ' --- |'.repeat(rows[0].cells.length))
      return lines.join('\n')
    }
    return inline(element)
  })
  return { body: blocks.join('\n\n'), blocks: blocks.length, chars: root.textContent.length }
}
