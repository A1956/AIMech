import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown, stripMarkdownForSpeech } from '../src/utils/markdown.js'

test('粗体、斜体与变量下划线不误判', () => {
  const html = renderMarkdown('这是 **加粗** 和 __强调__，以及 *斜体* 与 _倾斜_；变量 max_speed 不变。')
  assert.match(html, /<strong>加粗<\/strong>/)
  assert.match(html, /<strong>强调<\/strong>/)
  assert.match(html, /<em>斜体<\/em>/)
  assert.match(html, /<em>倾斜<\/em>/)
  assert.match(html, /max_speed/)
})

test('标题 1-4 级映射与五级标题降级', () => {
  const html = renderMarkdown('# 一级\n## 二级 **粗**\n### 三级\n#### 四级\n##### 五级不算')
  assert.match(html, /<h2>一级<\/h2>/)
  assert.match(html, /<h3>二级 <strong>粗<\/strong><\/h3>/)
  assert.match(html, /<h4>三级<\/h4>/)
  assert.match(html, /<h5>四级<\/h5>/)
  assert.match(html, /<p>##### 五级不算<\/p>/)
})

test('无序、有序与嵌套列表', () => {
  const html = renderMarkdown('- 第一项\n- 第二项\n  - 子项 A\n  - 子项 B\n\n1. 步骤一\n2. 步骤二')
  assert.match(html, /^<ul><li>第一项<\/li><li>第二项<ul><li>子项 A<\/li><li>子项 B<\/li><\/ul><\/li><\/ul>/)
  assert.match(html, /<ol><li>步骤一<\/li><li>步骤二<\/li><\/ol>/)
})

test('行内代码与围栏代码块不解析内部符号且转义 HTML', () => {
  assert.match(renderMarkdown('用 `a*b <tag>` 计算'), /<code>a\*b &lt;tag&gt;<\/code>/)
  const fenced = renderMarkdown('```js\nconst a = "<b>**x**</b>";\nconsole.log(123);\n```')
  assert.match(fenced, /<pre><code>const a = &quot;&lt;b&gt;\*\*x\*\*&lt;\/b&gt;&quot;;\nconsole\.log\(123\);<\/code><\/pre>/)
  assert.ok(!fenced.includes('<b>'))
})

test('流式中间态：未闭合粗体与未闭合代码块，数字不被占位符误删', () => {
  const openBold = renderMarkdown('这是 **尚未闭合')
  assert.ok(!openBold.includes('<strong>'))
  assert.ok(openBold.includes('**尚未闭合'))
  const closedBold = renderMarkdown('这是 **尚未闭合**')
  assert.match(closedBold, /<strong>尚未闭合<\/strong>/)

  const openFence = renderMarkdown('```py\nprint(12345)\n')
  assert.match(openFence, /<pre><code>print\(12345\)<\/code><\/pre>/)
  assert.equal(renderMarkdown('半径 12 与转速 600 rpm'), '<p>半径 12 与转速 600 rpm</p>')
})

test('引用块、分隔线与本地兜底纯文本换行保留', () => {
  const quote = renderMarkdown('> 第一行\n> 第二行 **重点**\n\n---')
  assert.match(quote, /<blockquote><p>第一行<br>第二行 <strong>重点<\/strong><\/p><\/blockquote><hr>/)
  assert.equal(renderMarkdown('结论：A\n机理：B\n工程上：C'), '<p>结论：A<br>机理：B<br>工程上：C</p>')
})

test('安全链接与裸链接、危险协议拒绝', () => {
  const internal = renderMarkdown('[查看案例](/learn/cases/2)')
  assert.match(internal, /<a href="\/learn\/cases\/2" rel="noopener">查看案例<\/a>/)
  const ext = renderMarkdown('[官网](https://example.com/a?b=1&c=2)')
  assert.match(ext, /href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer"/)
  assert.ok(!renderMarkdown('[邮箱](mailto:a@b.com)').includes('target="_blank"'))

  for (const bad of ['[点我](javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD4=)', '[y](//evil.com)']) {
    assert.ok(!renderMarkdown(bad).includes('<a '), `should not render anchor: ${bad}`)
  }

  const bare = renderMarkdown('详见 https://example.com/doc?x=1，参考 https://a.b/c(1)。')
  assert.match(bare, /<a href="https:\/\/example\.com\/doc\?x=1"[^>]*>https:\/\/example\.com\/doc\?x=1<\/a>，参考/)
  assert.ok(bare.includes('<a href="https://a.b/c(1)"'))
  assert.ok(bare.includes('。</p>'))
})

test('XSS 注入全部转义为纯文本', () => {
  const payload = '<img src=x onerror=alert(1)><script>alert(1)</script><a href="javascript:alert(2)">hack</a>'
  const html = renderMarkdown(payload)
  assert.ok(!html.includes('<img'))
  assert.ok(!html.includes('<script>'))
  assert.ok(!html.includes('<a '))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(renderMarkdown('[<b>x</b>](https://ok.com)').includes('&lt;b&gt;x&lt;/b&gt;'))
})

test('语音朗读清洗去除 Markdown 符号并保留可读文字', () => {
  const raw = '# 标题\n**重点** 见 [案例](/learn/cases/1)，链接 https://example.com/a\n> 引用 `code`\n- 列表 max_speed\n---'
  const speech = stripMarkdownForSpeech(raw)
  assert.ok(!/[#*>`\[\]]/.test(speech))
  assert.ok(!speech.includes('example.com'))
  assert.ok(speech.includes('重点') && speech.includes('案例'))
  assert.ok(speech.includes('max speed'))
})
