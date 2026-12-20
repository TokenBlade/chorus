// Playwright serializes extract alone. All helpers must run inside the page.
export function extract(root: Element, expected?: {
  row: string, attribute: string, id: string, url: string
}) {
  if (expected && (!root.isConnected || location.href !== expected.url ||
      root.closest(expected.row)?.getAttribute(expected.attribute) !== expected.id))
    throw new Error('Message changed during extraction')
  function required(text: string): string {
    if (!text.trim()) throw new Error('Empty content')
    return text
  }

  // Never select just the first matching child and lose its siblings.
  function children(parent: Element, selector: string) {
    const result: Element[] = []
    for (const node of parent.childNodes) {
      if (node instanceof Comment || (node instanceof Text && !node.data.trim())) continue
      if (!(node instanceof Element && node.matches(selector))) throw new Error('Unexpected child of ' + parent.localName)
      result.push(node)
    }
    if (!result.length) throw new Error('Empty ' + parent.localName)
    return result
  }

  function codeText(node: Node): string {
    if (node instanceof Text) return node.data
    if (node instanceof Comment) return ''
    if (node instanceof HTMLBRElement) return '\n'
    if (!(node instanceof Element && node.matches('pre,code,span'))) throw new Error('Unexpected code content')
    return Array.from(node.childNodes, codeText).join('')
  }

  function code(element: Element): string {
    const block = element.localName === 'pre'
    const parts = block ? children(element, 'code') : [element]
    const source = parts[0]
    if (!source || parts.length !== 1 || source.querySelector('pre,code')) throw new Error('Ambiguous code block')
    // Whitespace outside the code tag is also significant inside pre.
    const text = required(codeText(element))
    let width = block ? 3 : 1
    for (const match of text.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1)
    const fence = '`'.repeat(width)
    if (!block) {
      const pad = /^`|`$|^ .* $/s.test(text) ? ' ' : ''
      return fence + pad + text + pad + fence
    }
    const classes = [...source.classList, ...element.classList]
    const language = source.getAttribute('data-language') ?? element.getAttribute('data-language') ??
      classes.find(c => /^(language|lang)-/.test(c))?.replace(/^(language|lang)-/, '') ?? ''
    if (!/^[\w.+#-]*$/.test(language)) throw new Error('Invalid code language')
    return fence + language + '\n' + text + '\n' + fence
  }

  // KaTeX renders the same source twice. Only consume a single formula,
  // never an arbitrary ancestor that happens to contain an annotation.
  const formula = '[data-math],.math-block,.katex,.katex-display'
  function math(element: Element): string {
    const annotations = element.querySelectorAll('annotation[encoding="application/x-tex"]')
    if (annotations.length > 1 || element.querySelector('a,button,[data-math],script,template'))
      throw new Error('Ambiguous formula')
    for (const part of [element, ...element.querySelectorAll('.katex-display,.katex,.katex-mathml')]) {
      if (part.localName !== 'math' && part.children.length)
        children(part, '.katex-display,.katex,.katex-html,.katex-mathml,math,annotation')
    }
    const tex = element.getAttribute('data-math') ?? annotations[0]?.textContent
    if (!tex?.trim()) throw new Error('Missing TeX')
    const display = element.matches('.math-block,.katex-display,[display="block"],[data-math-style="display"]') ||
      element.querySelector('.katex-display,math[display="block"]')
    const delimiter = display ? '$$' : '$'
    return delimiter + tex + delimiter
  }

  function link(element: Element): string {
    const href = element.getAttribute('href')?.trim()
    const url = href && URL.parse(href, element.baseURI)
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new Error('Unsupported URL')
    const target = url.href.replaceAll('(', '%28').replaceAll(')', '%29')
    // Markdown links cannot span blank lines. Repeat the destination per paragraph.
    return required(flow(element, true)).split('\n\n').map(label =>
      '[' + label.replace(/[\[\]]/g, '\\$&') + '](' + target + ')').join('\n\n')
  }

  function inline(node: Node): string {
    if (node instanceof Text) return node.data
    if (node instanceof Comment) return ''
    if (!(node instanceof Element)) throw new Error('Unknown node')
    const content = () => Array.from(node.childNodes, inline).join('')
    switch (node.localName) {
      case 'math': return math(node)
      case 'span':
        if (node.matches(formula)) return math(node)
        if (node.matches('.katex-html,.katex-mathml,.katex-error')) throw new Error('Partial formula')
        return content()
      case 'a': return link(node)
      case 'strong': case 'b': return '**' + required(content()) + '**'
      case 'em': case 'i': return '*' + required(content()) + '*'
      case 's': case 'del': return '~~' + required(content()) + '~~'
      case 'code': return code(node)
      case 'br': return '\n'
      default: throw new Error('Unknown inline ' + node.localName)
    }
  }

  function table(element: Element): string {
    const rows = children(element, 'thead,tbody,tfoot,tr').flatMap(section =>
      section.localName === 'tr' ? [section] : children(section, 'tr'))
    let width = 0
    const lines = rows.map(row => {
      const cells = children(row, 'th,td')
      width ||= cells.length
      if (width !== cells.length) throw new Error('Uneven table')
      return '| ' + cells.map(cell => {
        if (!(cell instanceof HTMLTableCellElement) || cell.colSpan !== 1 || cell.rowSpan !== 1)
          throw new Error('Unsupported table span')
        return flow(cell, true).replaceAll('|', '\\|').replace(/\n+/g, '<br>')
      }).join(' | ') + ' |'
    })
    lines.splice(1, 0, '|' + ' --- |'.repeat(width))
    return lines.join('\n')
  }

  function list(element: Element): string {
    const ordered = element instanceof HTMLOListElement
    let number = ordered ? element.start : 1
    if (ordered && element.reversed) throw new Error('Reversed list')
    return children(element, 'li').map(item => {
      if (ordered && item instanceof HTMLLIElement && item.hasAttribute('value')) number = item.value
      const marker = ordered ? number++ + '. ' : '- '
      return marker + required(flow(item)).replace(/\n(?=.)/g, '\n' + ' '.repeat(marker.length))
    }).join('\n')
  }

  // Group adjacent inline nodes, preserving text on both sides of nested blocks.
  // Link labels and table cells can contain paragraphs but not arbitrary blocks.
  function flow(parent: Element, limited = false): string {
    let body = '', run = ''
    function append(text: string, nested = false) {
      if (body) body += nested ? '\n' : '\n\n'
      body += text
    }
    function flush() {
      if (run.trim()) append(run.trim())
      run = ''
    }
    for (const node of parent.childNodes) {
      if (!(node instanceof Element && node.matches('p,div,h1,h2,h3,h4,h5,h6,blockquote,pre,table,ol,ul,hr'))) {
        run += inline(node)
        continue
      }
      flush()
      const tag = node.localName
      if (tag === 'div' && node.matches(formula)) append(math(node))
      else if (tag === 'div' || tag === 'p') append(required(flow(node, limited)))
      else if (limited) throw new Error('Unsupported nested block')
      else if (tag === 'pre') append(code(node))
      else if (tag === 'table') append(table(node))
      else if (tag === 'ul' || tag === 'ol') append(list(node), parent.localName === 'li')
      else if (tag === 'blockquote') append(required(flow(node)).split('\n').map(s => s ? '> ' + s : '>').join('\n'))
      else if (tag === 'hr') append('---')
      else append('#'.repeat(Number(tag[1])) + ' ' + required(Array.from(node.childNodes, inline).join('')))
    }
    flush()
    return body
  }

  // M2 compares the original top-level element count and raw DOM text length.
  if (Array.from(root.childNodes).some(n => n instanceof Text && n.data.trim())) throw new Error('Unwrapped text')
  return { body: required(flow(root)), blocks: root.children.length, chars: root.textContent.length }
}
