import { describe, expect, it } from 'vitest';
import { Editor, Node as TiptapNode, type JSONContent } from '@tiptap/core';
import { createUltraKit } from '../kit';
import { ImageFigure } from '../extensions/image-figure';
import { docToMarkdown } from './serialize';
import { inlineToHTML, markdownToHTML } from './parse';
import { looksLikeMarkdown } from './index';

function editorWith(html: string) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  return new Editor({ element, content: html, extensions: createUltraKit() });
}

/** HTML in, Markdown out. */
function toMarkdown(html: string): string {
  const editor = editorWith(html);
  const markdown = docToMarkdown(editor.state.doc);
  editor.destroy();
  return markdown;
}

/** Markdown → document → Markdown. What survives a save-and-reopen. */
function roundTrip(markdown: string): string {
  const editor = editorWith(markdownToHTML(markdown));
  const out = docToMarkdown(editor.state.doc);
  editor.destroy();
  return out;
}

/** 文档里的内联节点 → Markdown。用 JSON 构造：HTML 解析会 trim 掉块边缘的空白。 */
function markdownOfInline(content: JSONContent[]): string {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createUltraKit(),
    content: { type: 'doc', content: [{ type: 'paragraph', content }] }
  });
  const markdown = docToMarkdown(editor.state.doc);
  editor.destroy();
  return markdown;
}

/** 文档里的字面文本 → Markdown。从节点构造，避免 HTML 转义把被测文本提前改写。 */
function markdownOfText(text: string): string {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: createUltraKit(),
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
    }
  });
  const markdown = docToMarkdown(editor.state.doc);
  editor.destroy();
  return markdown;
}

describe('document to markdown', () => {
  it('writes headings, paragraphs and rules', () => {
    expect(toMarkdown('<h1>标题</h1><p>正文</p><hr>')).toBe('# 标题\n\n正文\n\n---');
    expect(toMarkdown('<h3>三级</h3>')).toBe('### 三级');
  });

  it('writes the inline marks it has syntax for', () => {
    expect(toMarkdown('<p><strong>b</strong> <em>i</em> <s>d</s></p>')).toBe('**b** *i* ~~d~~');
    expect(toMarkdown('<p><code>x</code></p>')).toBe('`x`');
    expect(toMarkdown('<p><a href="https://x.com">a</a></p>')).toBe('[a](https://x.com)');

    // 标记可以覆盖末尾字符是空格的文本节点。分隔符不能把它吞进去，
    // 否则解析器会把标点当成字面字符。
    expect(toMarkdown('<p>a<strong>b </strong>c</p>')).toBe('a**b** c');
    expect(toMarkdown('<p>a<em>x </em>b</p>')).toBe('a*x* b');
    expect(toMarkdown('<p>a<s>d </s>b</p>')).toBe('a~~d~~ b');

    // 标记也可能只覆盖空白；这种标记没有对应的分隔符写法。
    const element = document.createElement('div');
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: createUltraKit(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: ' ', marks: [{ type: 'bold' }] },
              { type: 'text', text: 'b' }
            ]
          }
        ]
      }
    });
    expect(docToMarkdown(editor.state.doc)).toBe('a b');
    editor.destroy();
  });

  it('keeps the text of a mark markdown cannot express', () => {
    // Underline has no Markdown; losing the styling is fine, losing the word is not.
    expect(toMarkdown('<p><u>下划线</u></p>')).toBe('下划线');
  });

  it('escapes a literal tilde so it cannot come back as syntax', () => {
    // Unescaped, `~~x~~` returns as a strikethrough nobody applied — and a
    // paragraph of `~~~` opens a fence that swallows the rest of the document.
    expect(toMarkdown('<p>~~开心~~啦</p>')).toBe('\\~\\~开心\\~\\~啦');
    expect(markdownToHTML(toMarkdown('<p>~~开心~~啦</p>'))).toBe('<p>~~开心~~啦</p>');
    expect(markdownToHTML(toMarkdown('<p>~~~</p><p>后面的正文</p>'))).toBe(
      '<p>~~~</p><p>后面的正文</p>'
    );
  });

  it('escapes literal text the parser would read back as an entity', () => {
    // 字面文本 `&amp;` 不是 Markdown 实体；不转义的话源码模式一进一出就被解码成 `&`。
    // 只把“实体语法”的起始 `&` 写成 `&amp;`，再解析一层正好还原字面序列。
    expect(markdownOfText('&amp;')).toBe('&amp;amp;');
    expect(markdownOfText('&lt;')).toBe('&amp;lt;');
    expect(markdownOfText('&copy;')).toBe('&amp;copy;');
    expect(markdownOfText('AT&amp;T')).toBe('AT&amp;amp;T');
    expect(markdownOfText('&#65;')).toBe('&amp;#65;');
    expect(markdownOfText('&#x41;')).toBe('&amp;#x41;');

    // 不构成实体语法的 `&` 保持原样，不制造无谓的转义噪声。
    expect(markdownOfText('a & b')).toBe('a & b');
    expect(markdownOfText('x &amp y')).toBe('x &amp y');
  });

  it('round-trips literal entity-like text through markdown', () => {
    for (const text of [
      '&amp;',
      '&lt;',
      '&copy;',
      'AT&amp;T',
      '&#65;',
      '&#x41;',
      'a & b',
      'x &amp y'
    ]) {
      const markdown = markdownOfText(text);
      expect(roundTrip(markdown)).toBe(markdown);
    }
  });

  it('still writes a real strikethrough, tildes in its text and all', () => {
    expect(toMarkdown('<p><s>删</s></p>')).toBe('~~删~~');
    expect(markdownToHTML(toMarkdown('<p><s>a~b</s></p>'))).toBe('<p><s>a~b</s></p>');
  });

  it('escapes a leading number by its punctuation, not its digits', () => {
    // `\1.` is not a valid escape — Markdown only escapes punctuation — so the
    // backslash comes back as text and the author sees one they never typed.
    expect(toMarkdown('<p>1. 正文</p>')).toBe('1\\. 正文');
    expect(toMarkdown('<p>2) 第二</p>')).toBe('2\\) 第二');
    expect(markdownToHTML(toMarkdown('<p>1. 正文</p>'))).toBe('<p>1. 正文</p>');
    expect(markdownToHTML(toMarkdown('<p>2024. 全年营收</p>'))).toBe('<p>2024. 全年营收</p>');
  });

  it('writes a code span that itself contains backticks', () => {
    expect(toMarkdown('<p><code>a`b</code></p>')).toBe('``a`b``');
    // A backtick at the very edge needs padding, or the fences run together.
    expect(toMarkdown('<p><code>`x`</code></p>')).toBe('`` `x` ``');
  });

  it('keeps marks that wrap a code span', () => {
    // 代码段本身是终端的，但外层的 link / 强调 Markdown 表达得了；程序化写入
    // 的文档（正常编辑路径被 `code.excludes` 挡住）也要能往返。
    const code = (marks: NonNullable<JSONContent['marks']>): JSONContent => ({
      type: 'text',
      text: 'x',
      marks
    });
    expect(
      markdownOfInline([
        code([{ type: 'link', attrs: { href: 'https://x.com' } }, { type: 'code' }])
      ])
    ).toBe('[`x`](https://x.com)');
    expect(markdownOfInline([code([{ type: 'bold' }, { type: 'code' }])])).toBe('**`x`**');
    expect(markdownOfInline([code([{ type: 'italic' }, { type: 'code' }])])).toBe('*`x`*');
    expect(markdownToHTML('[`x`](https://x.com)')).toBe(
      '<p><a href="https://x.com"><code>x</code></a></p>'
    );
  });

  it('keeps a link that wraps a block image', () => {
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: createUltraKit(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'image',
            attrs: { src: '/a.png', alt: 'a' },
            marks: [{ type: 'link', attrs: { href: 'https://x.com' } }]
          }
        ]
      }
    });
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();

    expect(markdown).toBe('[![a](/a.png)](https://x.com)');
  });

  it('preserves spaces at the edges of a code span', () => {
    // 解析器会按 CommonMark 去掉两侧各一个空格，所以序列化时必须先补一个，
    // 否则 `" x "` 回来就变成了 `"x"`。
    expect(markdownOfInline([{ type: 'text', text: ' x ', marks: [{ type: 'code' }] }])).toBe(
      '`  x  `'
    );
    expect(inlineToHTML('`  x  `')).toBe('<code> x </code>');
    // 全空白的代码段不去空格，也不能补，否则内容反而变长。
    expect(markdownOfInline([{ type: 'text', text: '   ', marks: [{ type: 'code' }] }])).toBe(
      '`   `'
    );
    expect(inlineToHTML('`   `')).toBe('<code>   </code>');
  });

  it('writes a link title and reads it back', () => {
    const html = '<p><a href="https://x.com" title="t">a</a></p>';
    expect(toMarkdown(html)).toBe('[a](https://x.com "t")');
    expect(markdownToHTML(toMarkdown(html))).toContain('title="t"');

    const backslash = '<p><a href="https://x.com" title="a\\b">a</a></p>';
    expect(markdownToHTML(toMarkdown(backslash))).toContain('title="a\\b"');
  });

  it('keeps a link whose protocol the editor itself allows', () => {
    const html = '<p><a href="ftp://example.com/x">a</a></p>';
    expect(markdownToHTML(toMarkdown(html))).toBe(html);
  });

  it('keeps a backslash inside a link destination', () => {
    // 解析器在扫描链接之前就处理反斜杠转义；destination 不双写的话，URL 里的
    // `\` 会把后一个字符当成转义吃掉（`a\*b` → `a*b`）。
    const html = '<p><a href="https://x.com/a\\*b">t</a></p>';
    expect(toMarkdown(html)).toBe('[t](https://x.com/a\\\\*b)');
    expect(markdownToHTML(toMarkdown(html))).toContain('href="https://x.com/a\\*b"');
  });

  it('keeps a backtick in a link destination and title', () => {
    // 反引号不转义时，解析器的代码段扫描会先把它配成 `<code>`，URL / 标题
    // 里就混进标记。
    const html = '<p><a href="https://x.com/a`b" title="t`t">x</a></p>';
    const markdown = toMarkdown(html);
    expect(markdown).toBe('[x](https://x.com/a\\`b "t\\`t")');
    expect(markdownToHTML(markdown)).toContain('href="https://x.com/a`b"');
    expect(markdownToHTML(markdown)).toContain('title="t`t"');
  });

  it('writes a link with no href as its text', () => {
    const editor = editorWith('<p>文字</p>');
    editor.chain().selectAll().setMark('link', { href: null }).run();
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();

    // `[文字]()` would only read back as broken syntax.
    expect(markdown).toBe('文字');
  });

  it('keeps edge spaces inside a link label', () => {
    // 链接的方括号没有“必须紧挨非空白字符”的限制：`[ b](url)` 解析回来标签就是
    // ` b`。把空格移到方括号外只会缩小可点击范围，所以 link 保留完整文本。
    // 用 JSON 构造文档：HTML 解析器会 trim 掉段落首尾的空白，这里要测的是
    // 序列化器本身，不能让编辑器先把空格吃掉。
    const link = (text: string): JSONContent => ({
      type: 'text',
      text,
      marks: [{ type: 'link', attrs: { href: 'https://x.com' } }]
    });
    expect(markdownOfInline([link(' b')])).toBe('[ b](https://x.com)');
    expect(markdownOfInline([link('b ')])).toBe('[b ](https://x.com)');
    expect(markdownOfInline([link(' b ')])).toBe('[ b ](https://x.com)');

    // 段落中间的空白不会被编辑器 trim，可以走完整的“保存再打开”往返。
    expect(toMarkdown('<p>x<a href="https://x.com"> b </a>y</p>')).toBe('x[ b ](https://x.com)y');
    expect(markdownToHTML('x[ b ](https://x.com)y')).toBe(
      '<p>x<a href="https://x.com"> b </a>y</p>'
    );
    expect(roundTrip('x[ b ](https://x.com)y')).toBe('x[ b ](https://x.com)y');
  });

  it('keeps emphasis edge-space handling when the text is also a link', () => {
    // 链接先包住整段文本（空格留在方括号内），强调再包链接：星号两侧是 `[` 和
    // `)`，本来就没有空白，结果同时满足两种语法。
    expect(toMarkdown('<p>x<strong><a href="https://x.com"> b</a></strong></p>')).toBe(
      'x**[ b](https://x.com)**'
    );
    expect(toMarkdown('<p>x<em><a href="https://x.com">b </a></em>y</p>')).toBe(
      'x*[b ](https://x.com)*y'
    );
    expect(roundTrip('x**[ b](https://x.com)**')).toBe('x**[ b](https://x.com)**');
    expect(roundTrip('x*[b ](https://x.com)*y')).toBe('x*[b ](https://x.com)*y');

    // 没有 link 的强调仍然把边缘空白外移，本任务的改动不回归。
    expect(toMarkdown('<p>a<strong> b </strong>c</p>')).toBe('a **b** c');
    expect(toMarkdown('<p>a<em> b </em>c</p>')).toBe('a *b* c');
    expect(toMarkdown('<p>a<s> b </s>c</p>')).toBe('a ~~b~~ c');
  });

  it('round-trips adjacent bold and italic runs without merging delimiters', () => {
    // 相邻节点各自包标记，`**a**` + `*b*` + `**c**` 必然拼出 `***`。解析器若把
    // 它当成一对三连定界符，b 会被读成嵌套的 em>strong，源码模式一进一出就改
    // 了格式。
    const html = '<p><strong>a</strong><em>b</em><strong>c</strong></p>';
    expect(toMarkdown(html)).toBe('**a***b***c**');
    expect(markdownToHTML(toMarkdown(html))).toBe(html);

    // 同样的合并会出现在「粗体里带链接」与斜体相接处：`**a****[b](…)***c*`。
    // 读错时不仅多出 italic，还会把星号当正文写进文本。
    const linked =
      '<p><strong>a</strong><strong><a href="https://x.com">b</a></strong><em>c</em></p>';
    expect(toMarkdown(linked)).toBe('**a****[b](https://x.com)***c*');
    expect(markdownToHTML(toMarkdown(linked))).toBe(linked);
  });

  it('keeps entity escaping inside a link label', () => {
    // 链接文本里的字面实体仍要转义（G4）：源码模式一进一出不能被解码成字符。
    const markdown = 'x[&amp;amp;](https://x.com)y';
    expect(toMarkdown('<p>x<a href="https://x.com">&amp;amp;</a>y</p>')).toBe(markdown);
    expect(roundTrip(markdown)).toBe(markdown);
  });

  // A bare destination cannot hold whitespace, and can only hold parentheses
  // that pair up. Written bare, each of these reads back as literal text or as a
  // truncated URL — the link is lost on the way through source mode.
  it('wraps a URL that a bare destination could not carry', () => {
    expect(toMarkdown('<p><a href="https://x.com/a b">t</a></p>')).toBe('[t](<https://x.com/a b>)');
    expect(toMarkdown('<p><a href="https://x.com/a(b">t</a></p>')).toBe('[t](<https://x.com/a(b>)');
    expect(toMarkdown('<p><a href="https://x.com/a)b">t</a></p>')).toBe('[t](<https://x.com/a)b>)');
    expect(toMarkdown('<p><img src="https://x.com/a b.png" alt="a"></p>')).toBe(
      '![a](<https://x.com/a b.png>)'
    );
  });

  it('wraps a URL that only contains a left angle bracket', () => {
    // 只有 `>` 才让 `<...>` 无解；只有 `<` 时仍应包裹，否则空格/未配对括号
    // 会把这个链接读成字面文本。
    const html = '<p><a href="a b<c">t</a></p>';
    const markdown = toMarkdown(html);
    expect(markdown).toBe('[t](<a b<c>)');
    expect(markdownToHTML(markdown)).toContain('href="a b&lt;c"');
  });

  it('leaves a URL with balanced parentheses bare', () => {
    expect(toMarkdown('<p><a href="https://x.com/a(b)">t</a></p>')).toBe('[t](https://x.com/a(b))');
    expect(toMarkdown('<p><a href="https://x.com/a">t</a></p>')).toBe('[t](https://x.com/a)');
  });

  it('separates words when a cell holds nested blocks', () => {
    // 单元格不能放列表，但拍平时必须留空格；否则两项 `a`、`b` 粘成 `ab`。
    const html =
      '<table><tbody><tr><th><p>h</p></th></tr><tr><td><ul><li><p>a</p></li>' +
      '<li><p>b</p></li></ul></td></tr></tbody></table>';

    expect(toMarkdown(html)).toBe('| h |\n| --- |\n| a b |');
    expect(markdownToHTML(toMarkdown(html))).toContain('<td><p>a b</p></td>');
  });

  it('pads a row that a merged cell left short', () => {
    const html =
      '<table><tbody><tr><th><p>甲</p></th><th><p>乙</p></th></tr>' +
      '<tr><td colspan="2"><p>合并</p></td></tr></tbody></table>';

    expect(toMarkdown(html)).toBe('| 甲 | 乙 |\n| --- | --- |\n| 合并 |  |');
  });

  it('separates a list item that holds more than one paragraph', () => {
    expect(toMarkdown('<ul><li><p>一段</p><p>二段</p></li></ul>')).toBe('- 一段\n\n  二段');
  });

  it('skips an empty paragraph inside a list item', () => {
    // The bullet stays — the item exists — but with no trailing space, which some
    // renderers would otherwise read as a hard break.
    expect(toMarkdown('<ul><li><p></p></li><li><p>有字</p></li></ul>')).toBe('-\n- 有字');
  });

  it('round-trips an empty list item, bare marker and all', () => {
    expect(roundTrip('-\n- 有字')).toBe('-\n- 有字');
    expect(roundTrip('1. 一\n2.\n3. 三')).toBe('1. 一\n2.\n3. 三');
  });

  it('keeps a rule after an empty leading paragraph inside the item', () => {
    // 空首段必须独占标记那一行：跟着块写成 `- ---`，解析器会先把它当成
    // 分隔线（`- ---` 本身就是合法语法），列表和这个空项一起消失。
    expect(toMarkdown('<ul><li><p></p><hr><p></p></li></ul>')).toBe('-\n  ---');
    // listItem 的内容表达式是 `paragraph block*`，块不能打头；解析器补一个
    // 空段落，ProseMirror 才不会把 `---` 挪到列表外面。
    expect(markdownToHTML('-\n  ---')).toBe('<ul><li><p></p><hr></li></ul>');
    expect(roundTrip('-\n  ---')).toBe('-\n  ---');
  });

  it('keeps an ordered item whose first paragraph is empty', () => {
    expect(toMarkdown('<ol><li><p></p><hr></li></ol>')).toBe('1.\n   ---');
    expect(roundTrip('1.\n   ---')).toBe('1.\n   ---');
  });

  it('keeps a nested list after an empty leading paragraph inside the item', () => {
    const html = '<ul><li><p></p><ul><li><p>b</p></li></ul></li></ul>';
    expect(toMarkdown(html)).toBe('-\n  - b');
    expect(markdownToHTML('-\n  - b')).toBe('<ul><li><p></p><ul><li>b</li></ul></li></ul>');
    expect(roundTrip('-\n  - b')).toBe('-\n  - b');
  });

  it('separates a nested list whose first item is empty with a blank line', () => {
    // 空标记不能打断段落：紧贴父项正文写成 `- a\n  -` 时，`-` 会被读成段落
    // 的惰性续行、嵌套空项整个丢失。空行后的空标记才能开出一个新的嵌套项。
    const html = '<ul><li><p>a</p><ul><li><p></p></li></ul></li></ul>';
    expect(toMarkdown(html)).toBe('- a\n\n  -');
    expect(markdownToHTML('- a\n\n  -')).toBe('<ul><li>a<ul><li><p></p></li></ul></li></ul>');
    expect(roundTrip('- a\n\n  -')).toBe('- a\n\n  -');
  });

  it('keeps the items after an empty first nested item', () => {
    const html = '<ul><li><p>a</p><ul><li><p></p></li><li><p>b</p></li></ul></li></ul>';
    expect(toMarkdown(html)).toBe('- a\n\n  -\n  - b');
    expect(markdownToHTML('- a\n\n  -\n  - b')).toBe(
      '<ul><li>a<ul><li><p></p></li><li>b</li></ul></li></ul>'
    );
    expect(roundTrip('- a\n\n  -\n  - b')).toBe('- a\n\n  -\n  - b');
  });

  it('keeps an image after an empty leading paragraph inside the item', () => {
    expect(toMarkdown('<ul><li><p></p><img src="/a.png"></li></ul>')).toBe('-\n  ![](/a.png)');
    // 图片是块节点，不能再包一层段落：包了会被提出段落、留下空段落。
    expect(markdownToHTML('-\n  ![](/a.png)')).toBe('<ul><li><p></p><img src="/a.png"></li></ul>');
    expect(roundTrip('-\n  ![](/a.png)')).toBe('-\n  ![](/a.png)');
  });

  it('keeps a table after an empty leading paragraph inside the item', () => {
    const html =
      '<ul><li><p></p><table><tbody><tr><th><p>甲</p></th></tr></tbody></table></li></ul>';
    const markdown = '-\n  | 甲 |\n  | --- |';
    expect(toMarkdown(html)).toBe(markdown);
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it('round-trips a code block inside a list item without eating its indentation', () => {
    const markdown = '- 说明\n\n  ```py\n  def f():\n      return 1\n  ```';
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it('round-trips hard breaks inside a list item', () => {
    expect(roundTrip('- a  \n  b  \n  c')).toBe('- a  \n  b  \n  c');
  });

  it('writes an empty heading so it survives the document trim', () => {
    // 空标题只写 `## ` 的话，结尾空格会被 trim 掉，再读就成了正文段落。
    // 解析器把“只有井号”的行认作空标题，所以补一段井号。
    expect(toMarkdown('<p>a</p><h2></h2>')).toBe('a\n\n## ##');
    expect(roundTrip('a\n\n## ##')).toBe('a\n\n## ##');
  });

  it('round-trips a non-1 ordered list start', () => {
    expect(toMarkdown('<ol start="5"><li><p>五</p></li><li><p>六</p></li></ol>')).toBe(
      '5. 五\n6. 六'
    );
    expect(roundTrip('5. 五\n6. 六')).toBe('5. 五\n6. 六');
  });

  it('round-trips a nested ordered list that starts above one', () => {
    // 正是空行让解析器能把子列表和恰好以 "5." 开头的折行句子区分开。
    expect(roundTrip('- a\n\n  5. b\n  6. c')).toBe('- a\n\n  5. b\n  6. c');
  });

  it('writes lists, nested and ordered', () => {
    expect(toMarkdown('<ul><li><p>a</p></li><li><p>b</p></li></ul>')).toBe('- a\n- b');
    expect(toMarkdown('<ol><li><p>a</p></li><li><p>b</p></li></ol>')).toBe('1. a\n2. b');
    expect(toMarkdown('<ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>')).toBe('- a\n  - b');
  });

  it('writes a blockquote with every line prefixed', () => {
    expect(toMarkdown('<blockquote><p>a</p><p>b</p></blockquote>')).toBe('> a\n>\n> b');
  });

  it('writes a fenced code block with its language', () => {
    expect(toMarkdown('<pre><code class="language-ts">const a = 1;</code></pre>')).toBe(
      '```ts\nconst a = 1;\n```'
    );
    expect(toMarkdown('<pre><code>plain</code></pre>')).toBe('```\nplain\n```');
  });

  it('keeps blank lines inside a code block', () => {
    // PEP 8 要求顶层定义之间留两个空行；序列化器不能把它当成块间距折叠掉。
    const code = 'def a():\n    pass\n\n\ndef b():\n    pass';
    const markdown = `\`\`\`py\n${code}\n\`\`\``;
    expect(toMarkdown(`<pre><code class="language-py">${code}</code></pre>`)).toBe(markdown);
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it('round-trips a heading whose text ends in a hash', () => {
    expect(roundTrip('## C#')).toBe('## C#');
    expect(roundTrip('## closed ##')).toBe('## closed');
  });

  it('转义标题结尾会被当成结束序列吃掉的井号', () => {
    // 空白后的井号串是 ATX 结束序列，整行只有井号则被读成空标题——两种情况
    // 都会静默吞掉作者写的 `#`。转义最后一个井号，前面的反斜杠让两条规则都不再命中。
    expect(toMarkdown('<h2>C #</h2>')).toBe('## C \\#');
    expect(toMarkdown('<h2>#</h2>')).toBe('## \\#');
    expect(toMarkdown('<h2>##</h2>')).toBe('## #\\#');
    expect(roundTrip('## C \\#')).toBe('## C \\#');
    expect(roundTrip('## \\#')).toBe('## \\#');
    expect(roundTrip('## #\\#')).toBe('## #\\#');
    // 空标题与普通标题的编码不受影响。
    expect(toMarkdown('<h2></h2>')).toBe('## ##');
    expect(toMarkdown('<h2>C#</h2>')).toBe('## C#');
  });

  it('lengthens the fence when the code contains one', () => {
    expect(toMarkdown('<pre><code>```</code></pre>')).toBe('````\n```\n````');
  });

  it('uses a tilde fence when the language contains a backtick', () => {
    // 反引号围栏的 info 里不能出现反引号，否则整块退回成段落、代码丢失。
    const html = '<pre><code class="language-a`b">x</code></pre>';
    expect(toMarkdown(html)).toBe('~~~a`b\nx\n~~~');
    expect(markdownToHTML(toMarkdown(html))).toBe(html);
  });

  it('escapes a line that would read back as a setext underline', () => {
    // 段落里的一行 `===` 是 setext 下划线；不转义的话整段会变成标题。
    expect(toMarkdown('<p>title<br>===</p>')).toBe('title  \n\\===');
    expect(markdownToHTML('title  \n\\===')).toBe('<p>title<br>===</p>');
  });

  it('writes an image, preferring its caption as the alt text', () => {
    expect(toMarkdown('<p><img src="/a.png" alt="图"></p>')).toBe('![图](/a.png)');
    expect(
      toMarkdown(
        '<figure class="ue-figure"><img src="/a.png"><figcaption>说明</figcaption></figure>'
      )
    ).toBe('![说明](/a.png)');
  });

  it('writes an image with neither caption nor alt', () => {
    expect(toMarkdown('<img src="/a.png">')).toBe('![](/a.png)');
  });

  it('does not grow an empty paragraph around a block image', () => {
    // 图片是块节点；解析器若把 `![...]` 包进 `<p>`，ProseMirror 会把它提出
    // 段落、留下一个空段落，源码模式一次往返就多出一段。
    expect(markdownToHTML('![a](/a.png)')).toBe('<img src="/a.png" alt="a">');
  });

  it('keeps a block image inside a quote, a list item and a table cell', () => {
    expect(markdownToHTML('> ![](/a.png)')).toBe('<blockquote><img src="/a.png"></blockquote>');
    expect(markdownToHTML('- x\n\n  ![](/a.png)')).toBe('<ul><li>x<img src="/a.png"></li></ul>');
    expect(markdownToHTML('| h |\n| --- |\n| ![](/a.png) |')).toBe(
      '<table><tbody><tr><th><p>h</p></th></tr><tr><td><img src="/a.png"></td></tr></tbody></table>'
    );
  });

  it('carries an image title across', () => {
    expect(toMarkdown('<img src="/a.png" alt="图" title="标题">')).toBe('![图](/a.png "标题")');
  });

  it('escapes a quote in an image title so the image survives', () => {
    const markdown = toMarkdown('<img src="/a.png" alt="a" title=\'say "hi"\'>');
    expect(markdown).toBe('![a](/a.png "say \\"hi\\"")');
    expect(markdownToHTML(markdown)).toContain('<img');
    expect(markdownToHTML(markdown)).toContain('title="say &quot;hi&quot;"');
  });

  it('writes an image node that has no source yet', () => {
    const editor = editorWith('<p></p>');
    editor.commands.insertContent({ type: 'image' });
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();

    expect(markdown).toBe('![]()');
  });

  it('keeps an image with no source through a round trip', () => {
    const editor = editorWith('<p></p>');
    editor.commands.insertContent({ type: 'image', attrs: { alt: '占位' } });
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();

    expect(markdown).toBe('![占位]()');
    expect(markdownToHTML(markdown)).toContain('<img');
  });

  it('writes an empty destination explicitly when the image has a title', () => {
    const editor = editorWith('<p></p>');
    editor.commands.insertContent({ type: 'image', attrs: { alt: '占位', title: '待选' } });
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();

    expect(markdown).toBe('![占位](<> "待选")');
    expect(markdownToHTML(markdown)).toContain('title="待选"');
  });

  it('writes a GFM table', () => {
    const html =
      '<table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr>' +
      '<tr><td><p>1</p></td><td><p>2</p></td></tr></tbody></table>';
    expect(toMarkdown(html)).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |');
  });

  it('escapes a pipe inside a table cell', () => {
    const html = '<table><tbody><tr><th><p>a|b</p></th></tr></tbody></table>';
    expect(toMarkdown(html)).toBe('| a\\|b |\n| --- |');
  });

  it('keeps an image that sits directly in a table cell', () => {
    // Image 是块节点，单元格允许它直接作为子节点。旧实现把整个 image 节点交给
    // serializeInline，只遍历了它空的子内容，图片就地消失。
    const html =
      '<table><tbody><tr><th><p>h</p></th></tr>' +
      '<tr><td><img src="/a.png" alt="图"></td></tr></tbody></table>';
    expect(toMarkdown(html)).toBe('| h |\n| --- |\n| ![图](/a.png) |');
    expect(markdownToHTML(toMarkdown(html))).toContain('src="/a.png"');
  });

  it('escapes a leading colon so a paragraph cannot be read as a table', () => {
    // 表格分隔线允许以 `:` 开头；行首不转义的话，正文第二行 `:---|` 会让整段
    // 被解析器当成 GFM 表格。
    const html = '<p>a|b<br>:---|</p>';
    const markdown = toMarkdown(html);
    expect(markdown).toBe('a|b  \n\\:---|');
    expect(markdownToHTML(markdown)).toBe('<p>a|b<br>:---|</p>');
  });

  it('flattens columns, which markdown has no syntax for', () => {
    const html =
      '<div class="ue-columns"><div class="ue-column"><p>左</p></div>' +
      '<div class="ue-column"><p>右</p></div></div>';
    // The layout is gone; both columns' prose is still there, in order.
    expect(toMarkdown(html)).toBe('左\n\n右');
  });

  it('escapes text that would otherwise read back as syntax', () => {
    expect(toMarkdown('<p>2 * 3 * 4</p>')).toBe('2 \\* 3 \\* 4');
    expect(toMarkdown('<p># 不是标题</p>')).toBe('\\# 不是标题');
    expect(toMarkdown('<p>- 不是列表</p>')).toBe('\\- 不是列表');
    expect(toMarkdown('<p>1. 不是有序列表</p>')).toBe('1\\. 不是有序列表');
  });

  it('writes a hard break as two trailing spaces', () => {
    expect(toMarkdown('<p>a<br>b</p>')).toBe('a  \nb');
  });

  it('drops a hard break that has no line to break', () => {
    // Markdown has no syntax for two breaks in a row: the second writes a line
    // holding only its own `  ` marker, and a blank line ends the paragraph. Kept,
    // it reads back as two paragraphs — a blank line the author never typed —
    // and shows in the source view as a line that looks empty but is not.
    expect(toMarkdown('<p>a<br><br>b</p>')).toBe('a  \nb');
    expect(toMarkdown('<p>a<br></p>')).toBe('a');
    expect(toMarkdown('<p><br>a</p>')).toBe('a');
    // A paragraph that is nothing but a break carries no text at all.
    expect(toMarkdown('<p>a</p><p><br></p><p>b</p>')).toBe('a\n\nb');
  });

  it('keeps a paragraph whole across a doubled break', () => {
    // The break is lost either way; the paragraph must not be.
    expect(markdownToHTML(toMarkdown('<p>a<br><br>b</p>'))).toBe('<p>a<br>b</p>');
  });

  it('folds a break inside a heading, which markdown can only write on one line', () => {
    // Spilled onto a second line the remainder comes back as a paragraph, so the
    // heading loses its level. A space costs the break and keeps the heading.
    expect(toMarkdown('<h2>标题<br>第二行</h2>')).toBe('## 标题 第二行');
    expect(toMarkdown('<h2><br><br>标题</h2>')).toBe('## 标题');
    expect(roundTrip('## 标题 第二行')).toBe('## 标题 第二行');
  });

  it('folds a break inside a table cell, marker and all', () => {
    // A cell is one line too. Left behind, the marker's two spaces show as a gap
    // that the next trip out would trim — so the source never settled.
    expect(toMarkdown('<table><tbody><tr><td><p>a<br>b</p></td></tr></tbody></table>')).toBe(
      '| a b |\n| --- |'
    );
  });

  it('drops empty paragraphs rather than emitting blank blocks', () => {
    expect(toMarkdown('<p>a</p><p></p><p>b</p>')).toBe('a\n\nb');
  });

  it('keeps a second paragraph in the list item it was written under', () => {
    const html = '<ul><li><p>一</p><p>续段</p></li><li><p>二</p></li></ul>';
    const markdown = '- 一\n\n  续段\n- 二';
    expect(toMarkdown(html)).toBe(markdown);
    // Read back as the end of the list, the continuation became a top-level
    // paragraph and split the list in two around itself — and each split wrote a
    // blank line of its own, so the source grew a line every way it was opened.
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it('still lets an unindented paragraph end the list', () => {
    expect(roundTrip('- 一\n- 二\n\n段落')).toBe('- 一\n- 二\n\n段落');
  });

  it('ends the list at a trailing blank line, with nothing after it to continue', () => {
    expect(markdownToHTML('- 一\n')).toBe('<ul><li>一</li></ul>');
  });

  it('returns an empty string for an empty document', () => {
    expect(toMarkdown('')).toBe('');
  });
});

describe('document to markdown, beyond the shipped schema', () => {
  /** An inline node a host might add — a mention chip, an emoji, a footnote marker. */
  const Chip = TiptapNode.create({
    name: 'chip',
    group: 'inline',
    inline: true,
    atom: true,
    parseHTML: () => [{ tag: 'span.chip' }],
    renderHTML: () => ['span', { class: 'chip' }]
  });

  /** A block node a host might add — a callout, an embed, a divider of its own. */
  const Callout = TiptapNode.create({
    name: 'callout',
    group: 'block',
    content: 'block+',
    parseHTML: () => [{ tag: 'div.callout' }],
    renderHTML: () => ['div', { class: 'callout' }, 0]
  });

  /** A textblock a host might add — a figure caption, a lede, a pull quote. */
  const Lede = TiptapNode.create({
    name: 'lede',
    group: 'block',
    content: 'inline*',
    // Above paragraph's own `p` rule, which otherwise wins the tie and swallows it.
    parseHTML: () => [{ tag: 'p.lede', priority: 60 }],
    renderHTML: () => ['p', { class: 'lede' }, 0]
  });

  function toMarkdownWith(html: string): string {
    const element = document.createElement('div');
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      content: html,
      // Images inline rather than as blocks, plus two node types this serialiser
      // has never heard of — the shape a host with its own extensions ends up in.
      extensions: [
        ...createUltraKit({ features: { image: false } }),
        ImageFigure.configure({ inline: true, allowBase64: true }),
        Chip,
        Callout,
        Lede
      ]
    });
    const markdown = docToMarkdown(editor.state.doc);
    editor.destroy();
    return markdown;
  }

  it('writes an image that sits inline in a paragraph', () => {
    expect(toMarkdownWith('<p>前 <img src="/a.png" alt="图"> 后</p>')).toBe('前 ![图](/a.png) 后');
  });

  it('keeps a link that wraps an inline image', () => {
    const html = '<p><a href="https://x.com"><img src="/a.png" alt="图"></a></p>';
    expect(toMarkdownWith(html)).toBe('[![图](/a.png)](https://x.com)');
    expect(markdownToHTML(toMarkdownWith(html))).toBe(html);
  });

  it('keeps the words around an inline node it has no syntax for', () => {
    expect(toMarkdownWith('<p>前 <span class="chip"></span> 后</p>')).toBe('前  后');
  });

  it('descends into a block node it does not know', () => {
    // Losing the callout's box is fine; losing the paragraph inside it is not.
    expect(toMarkdownWith('<div class="callout"><p>提示正文</p></div>')).toBe('提示正文');
  });

  it('writes the text of a textblock it does not know', () => {
    expect(toMarkdownWith('<p class="lede">导语</p>')).toBe('导语');
  });

  it('escapes block syntax at the start of a textblock it does not know', () => {
    // 自定义 textblock 与段落一样可能以 Markdown 语法字符开头；不转义的话
    // 源码模式退出时 `lede` 会变成标题 / 列表 / 引用，节点类型被静默换掉。
    expect(toMarkdownWith('<p class="lede"># 导语</p>')).toBe('\\# 导语');
    expect(toMarkdownWith('<p class="lede">- 导语</p>')).toBe('\\- 导语');
    expect(toMarkdownWith('<p class="lede">1. 导语</p>')).toBe('1\\. 导语');
    expect(toMarkdownWith('<p class="lede">> 导语</p>')).toBe('\\> 导语');
    expect(markdownToHTML(toMarkdownWith('<p class="lede"># 导语</p>'))).toBe('<p># 导语</p>');
  });

  it('drops an unknown wrapper whose contents are empty', () => {
    expect(toMarkdownWith('<div class="callout"><p></p></div><p>正文</p>')).toBe('正文');
  });

  it('drops an unknown block that has nothing in it', () => {
    // An empty block contributes no Markdown; a blank line between blocks would
    // be all it produced, and the joiner writes that anyway.
    expect(toMarkdownWith('<p class="lede"></p><p>正文</p>')).toBe('正文');
  });
});

describe('markdown round trip', () => {
  it.each([
    ['headings', '# 一\n\n## 二'],
    ['paragraph with marks', '**粗** 与 *斜* 与 ~~删~~'],
    ['inline code', '用 `git status` 看一眼'],
    ['link', '见 [文档](https://example.com)'],
    ['bullet list', '- a\n- b'],
    ['ordered list', '1. a\n2. b'],
    ['nested list', '- a\n  - b'],
    ['blockquote', '> 引用'],
    ['code block', '```ts\nconst a = 1;\n```'],
    ['thematic break', '---'],
    ['table', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
    ['image', '![图](/a.png)'],
    ['hard break', 'a  \nb'],
    ['escaped syntax', '2 \\* 3']
  ])('survives a round trip: %s', (_name, markdown) => {
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it('survives a whole document', () => {
    const markdown = [
      '# 标题',
      '',
      '一段 **正文**，里面有 [链接](https://example.com) 和 `代码`。',
      '',
      '- 第一项',
      '- 第二项',
      '  - 嵌套',
      '',
      '> 引用',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '| 列 | 值 |',
      '| --- | --- |',
      '| a | 1 |'
    ].join('\n');

    expect(roundTrip(markdown)).toBe(markdown);
  });
});

describe('looksLikeMarkdown', () => {
  it.each([
    '# 标题',
    '- 列表',
    '1. 有序',
    '> 引用',
    '```\ncode\n```',
    '---',
    '| a |\n| --- |',
    '看 [这里](https://x.com) 的 **说明**'
  ])('recognises %j', (text) => {
    expect(looksLikeMarkdown(text)).toBe(true);
  });

  it.each([
    '',
    '   ',
    '就是一段普通的话。',
    'a * b = c',
    '价格是 5-10 元',
    'Hello, world!',
    '只有一个 **加粗** 不算'
  ])('leaves %j alone', (text) => {
    // Rewriting someone's prose because it happened to contain an asterisk is
    // worse than leaving a stray bit of Markdown untouched.
    expect(looksLikeMarkdown(text)).toBe(false);
  });

  // Two inline signals are needed for a `true`, so each of these pairs an
  // emphasis run with a code span to isolate what the emphasis check itself says.
  it.each([
    ['**粗** 和 `code`', true],
    ['~~删~~ 和 `code`', true],
    ['**a*** 和 `code`', true],
    ['** 开头是空格** 和 `code`', false],
    ['**结尾是空格 ** 和 `code`', false],
    ['**** 和 `code`', false],
    ['开着的 **加粗 和 `code`', false],
    ['**跨\n行** 和 `code`', true]
  ])('reads the emphasis in %j as %s', (text, expected) => {
    expect(looksLikeMarkdown(text)).toBe(expected);
  });

  it('answers in linear time for a paste full of unpaired emphasis', () => {
    // `**kwargs` in pasted Python, `~~` used as a wave dash in Chinese: openers
    // with no closer. The lazy regexes this replaced ran to the end of the input
    // and backtracked once per opener, which took 2.7 s on this exact string.
    const text = 'lorem ipsum dolor sit amet **consectetur ~~adipiscing elit. '.repeat(16_000);

    const started = performance.now();
    const result = looksLikeMarkdown(text);
    const elapsed = performance.now() - started;

    expect(result).toBe(false);
    // Measured at ~1 ms. The bound is loose on purpose — this is here to catch a
    // return to quadratic scanning, not to police milliseconds on a busy machine.
    expect(elapsed).toBeLessThan(150);
  });
});
