/**
 * 轻量安全的 Markdown 渲染器（仅用于助教气泡，零外部依赖）。
 * 安全策略：
 * 1. 代码与链接先提取为占位符，其余原文统一 HTML 转义，原始 HTML/脚本一律按纯文本显示；
 * 2. 链接协议白名单（http/https/mailto/站内单斜杠路径），javascript:/data: 等一律拒绝渲染为链接；
 * 3. 外链带 rel="noopener noreferrer"，防止反向标签劫持。
 */

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const escapeHtml = (value) => String(value).replace(/[&<>"]/g, (ch) => HTML_ESCAPE_MAP[ch])

// 用不可见控制字符做占位符（运行时生成，源码不含字面控制字符），输入前统一剔除原文中的同类字符
const NUL_CHAR = String.fromCharCode(0)
const SENTINEL_OPEN = String.fromCharCode(1)
const SENTINEL_CLOSE = String.fromCharCode(2)
const SENTINEL_RE = new RegExp(`${SENTINEL_OPEN}(\\d+)${SENTINEL_CLOSE}`, 'g')
const TRAILING_URL_PUNCT = new Set(['.', ',', '!', '?', ';', ':', '，', '。', '！', '？', '；', '：', '、'])

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)[ \t]*$/
const HEADING_RE = /^ {0,3}(#{1,4})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/
const HR_RE = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/
const QUOTE_RE = /^ {0,3}>[ \t]?(.*)$/
const LIST_RE = /^(\s*)([-+*]|\d{1,9}[.)])\s+(.+)$/

const expandTabs = (line) => line.replace(/\t/g, '  ')
const indentOf = (raw) => expandTabs(raw).length - expandTabs(raw).trimStart().length
const hasControlChar = (value) => Array.from(value).some((ch) => ch.charCodeAt(0) < 32)

/** 校验链接地址并返回 { href, external }；不合法返回 null */
const normalizeUrl = (rawUrl) => {
  const u = String(rawUrl || '').trim()
  if (!u || hasControlChar(u) || /[\s<>"]/.test(u)) return null
  // 站内相对路径（仅限单斜杠开头，排除 // 协议相对跳转）
  if (u.startsWith('/') && !u.startsWith('//')) return { href: u, external: false }
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(u)) return { href: u, external: false }
  try {
    const parsed = new URL(u)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { href: parsed.href, external: true }
    }
  } catch {
    /* 非完整 URL */
  }
  return null
}

const buildAnchor = (href, external, innerHtml) => {
  const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : ' rel="noopener"'
  return `<a href="${escapeHtml(href)}"${attrs}>${innerHtml}</a>`
}

/** 粗体 / 斜体（在已完成 HTML 转义与链接/代码占位后执行） */
const formatEmphasis = (escapedText) =>
  escapedText
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w_])__([^_\n]+?)__(?![\w_])/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w_])_([^_\n]+?)_(?![\w_])/g, '$1<em>$2</em>')

const renderInline = (text) => {
  const tokens = []
  const pushToken = (html) => {
    tokens.push(html)
    return `${SENTINEL_OPEN}${tokens.length - 1}${SENTINEL_CLOSE}`
  }

  let working = String(text).split(NUL_CHAR).join('')
  // 1. 行内代码优先提取，内部不做强调/链接解析
  working = working.replace(/(`+)([^\n`]+?)\1/g, (_, _ticks, code) =>
    pushToken(`<code>${escapeHtml(code.trim())}</code>`),
  )

  // 2. 标准 [label](url) 链接
  working = working.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (full, label, urlPart) => {
    const url = normalizeUrl(String(urlPart).trim().split(/\s+/)[0])
    if (!url) return full
    const labelHtml = formatEmphasis(escapeHtml(label))
    return pushToken(buildAnchor(url.href, url.external, labelHtml))
  })

  // 3. 裸 http(s) 链接自动识别（剥离句末中英文标点与多余右括号）
  working = working.replace(/https?:\/\/[^\s<>"'，。！？；、）】\]]+/gi, (rawMatch) => {
    let clean = rawMatch
    while (clean.length && TRAILING_URL_PUNCT.has(clean[clean.length - 1])) clean = clean.slice(0, -1)
    const opens = (clean.match(/\(/g) || []).length
    let closes = (clean.match(/\)/g) || []).length
    while (closes > opens && clean.endsWith(')')) {
      clean = clean.slice(0, -1)
      closes -= 1
    }
    const url = normalizeUrl(clean)
    if (!url) return rawMatch
    const tail = rawMatch.slice(clean.length)
    return `${pushToken(buildAnchor(url.href, url.external, escapeHtml(clean)))}${escapeHtml(tail)}`
  })

  // 4. 剩余原文全部 HTML 转义后做强调，最后还原占位符（仅匹配带首尾哨兵的序号，不误伤正文数字）
  const formatted = formatEmphasis(escapeHtml(working))
  return formatted.replace(SENTINEL_RE, (_, index) => tokens[Number(index)] || '')
}

const isBlockStarter = (line) =>
  !line.trim() ||
  FENCE_RE.test(line) ||
  HEADING_RE.test(line) ||
  HR_RE.test(line) ||
  QUOTE_RE.test(line) ||
  LIST_RE.test(line)

const renderList = (lines, startIndex, baseIndent, depth) => {
  const items = []
  let i = startIndex
  const firstMatch = lines[i].match(LIST_RE)
  const isOrdered = /^\d/.test(firstMatch[2])

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      let look = i + 1
      while (look < lines.length && !lines[look].trim()) look += 1
      const nextMatch = look < lines.length ? lines[look].match(LIST_RE) : null
      if (nextMatch && indentOf(nextMatch[1]) === baseIndent) {
        i = look
        continue
      }
      break
    }

    const match = line.match(LIST_RE)
    if (match) {
      const curIndent = indentOf(match[1])
      if (curIndent < baseIndent) break
      if (curIndent > baseIndent) {
        if (!items.length) break
        const nested = renderList(lines, i, curIndent, depth + 1)
        items[items.length - 1].children.push(nested.html)
        i = nested.nextIndex
        continue
      }
      const itemOrdered = /^\d/.test(match[2])
      if (itemOrdered !== isOrdered) break
      items.push({ lines: [match[3]], children: [] })
      i += 1
      continue
    }

    // 缩进续行（如列表项下的补充说明）
    const curIndent = indentOf(line)
    if (items.length && curIndent >= baseIndent + 2 && !isBlockStarter(line)) {
      items[items.length - 1].lines.push(line.trim())
      i += 1
      continue
    }
    break
  }

  const tag = isOrdered ? 'ol' : 'ul'
  const body = items
    .map((item) => {
      const textHtml = item.lines.map((l) => renderInline(l)).join('<br>')
      return `<li>${textHtml}${item.children.join('')}</li>`
    })
    .join('')
  return { html: `<${tag}>${body}</${tag}>`, nextIndex: i }
}

const renderBlocks = (text, depth = 0) => {
  if (depth > 6) return `<p>${renderInline(text)}</p>`
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    // 1. 围栏代码块（未闭合时按流式当前已输出内容渲染到末尾）
    const fence = line.match(FENCE_RE)
    if (fence) {
      const markerChar = fence[1][0]
      const markerLen = fence[1].length
      const closeRe = new RegExp(`^ {0,3}${markerChar}{${markerLen},}[ \\t]*$`)
      const body = []
      i += 1
      while (i < lines.length && !closeRe.test(lines[i])) {
        body.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      const codeText = body.join('\n').replace(/\n$/, '')
      out.push(`<pre><code>${escapeHtml(codeText)}</code></pre>`)
      continue
    }

    // 2. 标题 1–4 级（映射为 h2–h5，适配聊天气泡视觉层级）
    const heading = line.match(HEADING_RE)
    if (heading) {
      const level = heading[1].length + 1
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i += 1
      continue
    }

    // 3. 分隔线
    if (HR_RE.test(line)) {
      out.push('<hr>')
      i += 1
      continue
    }

    // 4. 引用块
    if (QUOTE_RE.test(line)) {
      const inner = []
      while (i < lines.length) {
        const m = lines[i].match(QUOTE_RE)
        if (!m) break
        inner.push(m[1])
        i += 1
      }
      out.push(`<blockquote>${renderBlocks(inner.join('\n'), depth + 1)}</blockquote>`)
      continue
    }

    // 5. 有序 / 无序列表
    const listMatch = line.match(LIST_RE)
    if (listMatch) {
      const baseIndent = indentOf(listMatch[1])
      const list = renderList(lines, i, baseIndent, depth + 1)
      out.push(list.html)
      i = list.nextIndex > i ? list.nextIndex : i + 1
      continue
    }

    // 6. 普通段落：连续普通行之间用 <br> 换行（贴合聊天阅读习惯，保留本地兜底逐行排版）
    const paraLines = []
    while (i < lines.length && !isBlockStarter(lines[i])) {
      paraLines.push(lines[i])
      i += 1
    }
    out.push(`<p>${paraLines.map((l) => renderInline(l)).join('<br>')}</p>`)
  }

  return out.join('')
}

const htmlCache = new Map()

/** 将 Markdown 文本渲染为安全的 HTML 字符串（带小容量缓存以支撑流式增量渲染性能） */
export const renderMarkdown = (raw) => {
  const key = String(raw ?? '')
  if (!key.trim()) return ''
  if (htmlCache.has(key)) return htmlCache.get(key)
  const html = renderBlocks(key)
  if (htmlCache.size >= 200) htmlCache.delete(htmlCache.keys().next().value)
  htmlCache.set(key, html)
  return html
}

/** 语音朗读前剥离 Markdown 标记，只保留自然可读文字（自动过滤星号、井号、链接 URL） */
export const stripMarkdownForSpeech = (raw) => {
  let text = String(raw ?? '').replace(/\r\n?/g, '\n')
  text = text.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*$/gm, '')
  text = text.replace(/(`+)([^\n`]+?)\1/g, '$2')
  text = text.replace(/!?\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
  text = text.replace(/https?:\/\/[^\s]+/gi, '')
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
  text = text.replace(/^[ \t]*>[ \t]?/gm, '')
  text = text.replace(/^[ \t]*\d{1,9}[.)][ \t]+/gm, '')
  text = text.replace(/^[ \t]*[-+*][ \t]+/gm, '')
  text = text.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '')
  text = text.replace(/([A-Za-z0-9])_([A-Za-z0-9])/g, '$1 $2')
  text = text.replace(/\*\*|__|\*|_/g, '')
  return text.replace(/\n{3,}/g, '\n\n').trim()
}
