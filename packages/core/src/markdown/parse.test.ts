import { describe, expect, it } from 'vitest';
import { inlineToHTML, markdownToHTML } from './parse';

/** The parser's private-use sentinel for parked HTML, spelled out. */
const MARK = '\uE000';

/** 同一份输入 best-of-3 的解析耗时；性能测试用增长比，避免绝对耗时受机器影响。 */
const fastestParse = (input: string) => {
  let best = Infinity;
  for (let run = 0; run < 3; run += 1) {
    const started = performance.now();
    markdownToHTML(input);
    best = Math.min(best, performance.now() - started);
  }
  return best;
};

describe('inline markdown', () => {
  it('marks up emphasis, strong and strikethrough', () => {
    expect(inlineToHTML('*a* **b** ~~c~~')).toBe('<em>a</em> <strong>b</strong> <s>c</s>');
    expect(inlineToHTML('__b__ _i_')).toBe('<strong>b</strong> <em>i</em>');
  });

  it('reads a double delimiter as strong, not nested emphasis', () => {
    expect(inlineToHTML('**bold**')).toBe('<strong>bold</strong>');
    expect(inlineToHTML('***both***')).toBe('<em><strong>both</strong></em>');
  });

  it('leaves underscores inside a word alone', () => {
    // `snake_case_name` is an identifier, not italics with a stray underscore.
    expect(inlineToHTML('snake_case_name')).toBe('snake_case_name');
    expect(inlineToHTML('a _b_ c')).toBe('a <em>b</em> c');
    // 收标记只消费 run 里需要的那一个，剩下的按 CommonMark 留在标签外。
    expect(inlineToHTML('_a__')).toBe('<em>a</em>_');
  });

  it('leaves strikethrough delimiters next to whitespace literal', () => {
    // 开标记后、收标记前都必须是非空白，否则只是字面字符。
    expect(inlineToHTML('~~ a ~~')).toBe('~~ a ~~');
    expect(inlineToHTML('~~a ~~')).toBe('~~a ~~');
  });

  it('leaves intraword and unpaired underscore runs literal', () => {
    // 词内下划线不构成强调；未配对的连续下划线也不能拼出畸形标签。
    expect(inlineToHTML('a__b__c')).toBe('a__b__c');
    expect(inlineToHTML('a___b___c')).toBe('a___b___c');
    expect(inlineToHTML('x_____y')).toBe('x_____y');
    expect(inlineToHTML('a ______ b')).toBe('a ______ b');
  });

  it('nests emphasis and leaves unmatched delimiters as text', () => {
    expect(inlineToHTML('**a *b* c**')).toBe('<strong>a <em>b</em> c</strong>');
    expect(inlineToHTML('*a **b** c*')).toBe('<em>a <strong>b</strong> c</em>');
    expect(inlineToHTML('**a *b')).toBe('**a *b');
    expect(inlineToHTML('* a*')).toBe('* a*');
    // 下划线与删除线走独立的配对趟，未闭合时同样保持字面文本。
    expect(inlineToHTML('__a')).toBe('__a');
    expect(inlineToHTML('~~a')).toBe('~~a');
    expect(inlineToHTML('_a')).toBe('_a');
    // 收标记前是空白时不算收标记，要继续向后找。
    expect(inlineToHTML('*a * b*')).toBe('<em>a * b</em>');
  });

  it('lets emphasis run across a line break', () => {
    expect(inlineToHTML('*a\nb*')).toBe('<em>a\nb</em>');
    expect(inlineToHTML('**a\nb**')).toBe('<strong>a\nb</strong>');
  });

  it('reads a triple underscore run as em inside strong', () => {
    expect(inlineToHTML('___both___')).toBe('<em><strong>both</strong></em>');
  });

  it('takes code spans verbatim and lets them hold backticks', () => {
    expect(inlineToHTML('`a * b`')).toBe('<code>a * b</code>');
    expect(inlineToHTML('`` ` ``')).toBe('<code>`</code>');
    // Nothing inside a code span is syntax — including what looks like a link.
    expect(inlineToHTML('`[a](b)`')).toBe('<code>[a](b)</code>');
  });

  it('honours backslash escapes', () => {
    expect(inlineToHTML('\\*not italic\\*')).toBe('*not italic*');
    expect(inlineToHTML('\\`not code\\`')).toBe('`not code`');
    expect(inlineToHTML('a \\\\ b')).toBe('a \\ b');
    // CommonMark 转义的是所有 ASCII 标点，不只本方言用到的那些。
    expect(inlineToHTML('\\<')).toBe('&lt;');
    expect(inlineToHTML('\\&')).toBe('&amp;');
    expect(inlineToHTML('a\\=b')).toBe('a=b');
  });

  it('偶数个反斜杠后的代码段仍解析', () => {
    // 两个反斜杠先互相转义成一个字面反斜杠，其后的反引号仍是代码段开符。
    expect(markdownToHTML('a\\\\`x`')).toBe('<p>a\\<code>x</code></p>');
    // 奇数个（这里一个）才转义开符，整段保持字面文本。
    expect(markdownToHTML('a\\`x`')).toBe('<p>a`x`</p>');
    // 串首没有字符可回溯时同样按奇偶判断。
    expect(inlineToHTML('\\\\`x`')).toBe('\\<code>x</code>');
  });

  it('builds links and images, and lets a label carry emphasis', () => {
    expect(inlineToHTML('[a](https://x.com)')).toBe('<a href="https://x.com">a</a>');
    expect(inlineToHTML('[**a**](https://x.com)')).toBe(
      '<a href="https://x.com"><strong>a</strong></a>'
    );
    expect(inlineToHTML('![alt](/a.png)')).toBe('<img src="/a.png" alt="alt">');
    expect(inlineToHTML('![](/a.png)')).toBe('<img src="/a.png">');
    expect(inlineToHTML('![a](/a.png "t")')).toBe('<img src="/a.png" alt="a" title="t">');
    expect(inlineToHTML('[a](https://x.com "t")')).toBe('<a href="https://x.com" title="t">a</a>');
  });

  it('链接标签允许一层嵌套方括号', () => {
    // `[1]` 里的 `]` 是标签内部的方括号，不能被当作标签结尾提前截断。
    expect(markdownToHTML('[see [1]](https://x.com)')).toBe(
      '<p><a href="https://x.com">see [1]</a></p>'
    );
    expect(inlineToHTML('![see [1]](/a.png)')).toBe('<img src="/a.png" alt="see [1]">');
  });

  it('没有 destination 的方括号保持字面文本', () => {
    expect(inlineToHTML('[a] b')).toBe('[a] b');
    expect(inlineToHTML('a]b')).toBe('a]b');
    expect(inlineToHTML('[see [1]]')).toBe('[see [1]]');
  });

  it('链接不能嵌套链接，内层成链而外层退回字面文本', () => {
    expect(inlineToHTML('[a [b](https://y.com)](https://x.com)')).toBe(
      '[a <a href="https://y.com">b</a>](https://x.com)'
    );
  });

  it('链接标签里的图片仍会被渲染', () => {
    expect(inlineToHTML('[![a](/a.png)](https://x.com)')).toBe(
      '<a href="https://x.com"><img src="/a.png" alt="a"></a>'
    );
  });

  it('reads an escaped quote inside a link or image title', () => {
    expect(inlineToHTML('![a](/a.png "say \\"hi\\"")')).toBe(
      '<img src="/a.png" alt="a" title="say &quot;hi&quot;">'
    );
    expect(inlineToHTML('[a](https://x.com "say \\"hi\\"")')).toBe(
      '<a href="https://x.com" title="say &quot;hi&quot;">a</a>'
    );
  });

  it('reads a backslash inside a title', () => {
    expect(inlineToHTML('[a](https://x.com "a\\\\b")')).toBe(
      '<a href="https://x.com" title="a\\b">a</a>'
    );
  });

  it('builds an image whose destination is empty', () => {
    expect(inlineToHTML('![占位]()')).toBe('<img src="" alt="占位">');
    expect(inlineToHTML('![]()')).toBe('<img src="">');
    // 空 destination 写成 `<>` 时后面仍可以跟标题。
    expect(inlineToHTML('![占位](<> "t")')).toBe('<img src="" alt="占位" title="t">');
  });

  it('accepts an angle-bracketed URL with spaces in it', () => {
    expect(inlineToHTML('[a](<https://x.com/a b>)')).toBe('<a href="https://x.com/a b">a</a>');
  });

  // CommonMark lets a bare destination hold parentheses as long as they pair up.
  // Wikipedia and MSDN both put them in URLs, so stopping at the first `)` cuts
  // the link short and drops the tail into the paragraph as loose text.
  it('keeps balanced parentheses inside a bare URL', () => {
    expect(inlineToHTML('[a](https://x.com/a(b))')).toBe('<a href="https://x.com/a(b)">a</a>');
    expect(inlineToHTML('[a](https://en.wikipedia.org/wiki/Ruby_(programming_language))')).toBe(
      '<a href="https://en.wikipedia.org/wiki/Ruby_(programming_language)">a</a>'
    );
    expect(inlineToHTML('![alt](https://x.com/a(b).png)')).toBe(
      '<img src="https://x.com/a(b).png" alt="alt">'
    );
  });

  it('still ends a bare URL at the first unpaired closing parenthesis', () => {
    expect(inlineToHTML('[a](https://x.com/a)b)')).toBe('<a href="https://x.com/a">a</a>b)');
  });

  it('leaves a link whose text is a code span intact', () => {
    expect(inlineToHTML('[`x`](https://x.com)')).toBe('<a href="https://x.com"><code>x</code></a>');
  });

  it('turns two trailing spaces into a hard break', () => {
    expect(inlineToHTML('a  \nb')).toBe('a<br>b');
  });
});

describe('inline markdown safety', () => {
  it('escapes raw HTML rather than passing it through', () => {
    expect(inlineToHTML('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(inlineToHTML('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('refuses a javascript: link and leaves the source text visible', () => {
    expect(inlineToHTML('[click](javascript:alert(1))')).toBe('[click](javascript:alert(1))');
    expect(inlineToHTML('![x](javascript:alert(1))')).toBe('![x](javascript:alert(1))');
  });

  it('refuses a scheme hidden behind a Markdown backslash escape', () => {
    // 反斜杠转义先被换成占位符；协议检查若看的是占位符而不是还原后的 URL，
    // `javascript\:alert(1)` 就能躲过白名单，最终产出一个可执行的 href。
    // 退回字面文本（反斜杠已被转义处理吃掉），但绝不能产出 `<a href>`。
    expect(inlineToHTML('[x](javascript\\:alert(1))')).toBe('[x](javascript:alert(1))');
    expect(inlineToHTML('[x](javascript\\:alert(1))')).not.toContain('<a');
    expect(inlineToHTML('![x](data\\:text/html,<script>)')).not.toContain('<img');
  });

  it('refuses a data: image that is not an image', () => {
    expect(inlineToHTML('![x](data:text/html,<script>)')).toContain('data:text/html');
    expect(inlineToHTML('![x](data:text/html,<script>)')).not.toContain('<img');
    expect(inlineToHTML('![x](data:image/png;base64,AAA)')).toBe(
      '<img src="data:image/png;base64,AAA" alt="x">'
    );
  });

  it('escapes quotes so an attribute cannot be broken out of', () => {
    expect(inlineToHTML('[a](https://x.com/")')).toBe('<a href="https://x.com/&quot;">a</a>');
    expect(inlineToHTML('![a"b](/x.png)')).toBe('<img src="/x.png" alt="a&quot;b">');
  });

  it('cannot be tricked by a forged placeholder in the source', () => {
    // The parser parks finished HTML behind a private-use sentinel; a document
    // carrying that sentinel must not be able to name someone else's HTML.
    const forged = MARK + '0' + MARK + ' and `real`';
    const html = inlineToHTML(forged);

    // The sentinel is stripped, so index 0 stays the digit the author typed and
    // the only parked HTML is the code span this pass created itself.
    expect(html).toBe('0 and <code>real</code>');
    expect(html).not.toContain(MARK);
  });
});

describe('inline markdown entities', () => {
  it('decodes the legacy uppercase named entities', () => {
    // HTML5 只给这几个常用实体保留了大写别名；混合大小写不算。
    expect(inlineToHTML('&AMP; &LT; &GT; &QUOT; &COPY; &REG;')).toBe('&amp; &lt; &gt; &quot; © ®');
    expect(inlineToHTML('&Amp;')).toBe('&amp;Amp;');
  });

  it('decodes named entities', () => {
    // 输出仍是转义后的 HTML：`&amp;` 显示成 `&`，与旧行为（显示字面 `&amp;`）的区别
    // 在于这里只有一层转义。
    expect(inlineToHTML('a &amp; b')).toBe('a &amp; b');
    expect(inlineToHTML('&lt;tag&gt;')).toBe('&lt;tag&gt;');
    expect(inlineToHTML('&quot;x&quot;')).toBe('&quot;x&quot;');
    expect(inlineToHTML('&copy; &reg; &trade;')).toBe('© ® ™');
    expect(inlineToHTML('&hellip; &mdash; &ndash;')).toBe('… — –');
    expect(inlineToHTML('&laquo;x&raquo;')).toBe('«x»');
    expect(inlineToHTML('&nbsp;')).toBe(' ');
  });

  it('decodes decimal and hexadecimal numeric entities', () => {
    expect(inlineToHTML('&#65;&#66;')).toBe('AB');
    expect(inlineToHTML('&#x41;&#X42;')).toBe('AB');
    expect(inlineToHTML('&#20320;')).toBe('你');
  });

  it('keeps unknown or unterminated references literal', () => {
    expect(inlineToHTML('&foo;')).toBe('&amp;foo;');
    expect(inlineToHTML('&amp')).toBe('&amp;amp');
  });

  it('replaces an out-of-range code point with U+FFFD', () => {
    expect(inlineToHTML('&#0;')).toBe('�');
    expect(inlineToHTML('&#xD800;')).toBe('�');
    expect(inlineToHTML('&#x110000;')).toBe('�');
  });

  it('decodes exactly once', () => {
    // `&amp;lt;` 的显示结果是字面 `&lt;`，不能再解一层变成 `<`。
    expect(inlineToHTML('&amp;lt;')).toBe('&amp;lt;');
    expect(inlineToHTML('&amp;amp;')).toBe('&amp;amp;');
  });

  it('leaves a decoded angle bracket as text, never a tag', () => {
    const html = inlineToHTML('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('does not decode inside a code span', () => {
    // 代码段先被冻结，实体按 CommonMark 保持原样（最终 HTML 里 `&amp;` 是字面文本）。
    expect(inlineToHTML('`&amp;`')).toBe('<code>&amp;amp;</code>');
  });

  it('decodes a link label but leaves the URL alone', () => {
    expect(inlineToHTML('[a &amp; b](https://x.com)')).toBe(
      '<a href="https://x.com">a &amp; b</a>'
    );
    expect(inlineToHTML('![a &amp; b](/a.png)')).toBe('<img src="/a.png" alt="a &amp; b">');
  });

  it('does not let a numeric entity introduce Markdown syntax', () => {
    // 解出来的 `*` 是文本，不参与强调配对——实体解码发生在强调之后的效果。
    expect(inlineToHTML('&#42;x&#42;')).toBe('*x*');
  });

  it('decodes the source entity once, matching the literal character', () => {
    // Markdown 源文本里的 `&amp;` 按 CommonMark 解码成 `&`，与直接写 `&` 等价；
    // 字面实体文本（用户就是要看到 `&amp;` 五个字符）的往返护栏在
    // serialize.test.ts 的全链路用例里。
    expect(inlineToHTML('a &amp; b')).toBe(inlineToHTML('a & b'));
    expect(inlineToHTML('&#38;')).toBe('&amp;');
  });
});

describe('block markdown', () => {
  it('converts headings at every level', () => {
    expect(markdownToHTML('# a\n\n###### f')).toBe('<h1>a</h1><h6>f</h6>');
    expect(markdownToHTML('## closed ##')).toBe('<h2>closed</h2>');
  });

  it('converts paragraphs and joins their wrapped lines', () => {
    expect(markdownToHTML('one\ntwo\n\nthree')).toBe('<p>one\ntwo</p><p>three</p>');
  });

  it('converts a fenced code block with its language', () => {
    expect(markdownToHTML('```ts\nconst a = 1;\n```')).toBe(
      '<pre><code class="language-ts">const a = 1;</code></pre>'
    );
    expect(markdownToHTML('```\nplain\n```')).toBe('<pre><code>plain</code></pre>');
    expect(markdownToHTML('~~~py\nx = 1\n~~~')).toBe(
      '<pre><code class="language-py">x = 1</code></pre>'
    );
  });

  it('keeps markdown inside a code block as text', () => {
    expect(markdownToHTML('```\n# not a heading\n**not bold**\n```')).toBe(
      '<pre><code># not a heading\n**not bold**</code></pre>'
    );
  });

  it('closes an unterminated fence at the end of the document', () => {
    expect(markdownToHTML('```\na')).toBe('<pre><code>a</code></pre>');
  });

  it('lets a longer fence hold a shorter one', () => {
    expect(markdownToHTML('````\n```\n````')).toBe('<pre><code>```</code></pre>');
  });

  it('converts blockquotes, including lazy continuation lines', () => {
    expect(markdownToHTML('> a\n> b')).toBe('<blockquote><p>a\nb</p></blockquote>');
    expect(markdownToHTML('> a\nb')).toBe('<blockquote><p>a\nb</p></blockquote>');
    expect(markdownToHTML('> a\n\nb')).toBe('<blockquote><p>a</p></blockquote><p>b</p>');
  });

  it('ends a quote at a line that opens a block of its own', () => {
    expect(markdownToHTML('> a\n# H')).toBe('<blockquote><p>a</p></blockquote><h1>H</h1>');
    expect(markdownToHTML('> a\n- b')).toBe('<blockquote><p>a</p></blockquote><ul><li>b</li></ul>');
    expect(markdownToHTML('> a\n1. b')).toBe(
      '<blockquote><p>a</p></blockquote><ol><li>b</li></ol>'
    );
    expect(markdownToHTML('> a\n```\nc\n```')).toBe(
      '<blockquote><p>a</p></blockquote><pre><code>c</code></pre>'
    );
  });

  it('lets a list interrupt a paragraph only when it legally can', () => {
    expect(markdownToHTML('正文\n- b')).toBe('<p>正文</p><ul><li>b</li></ul>');
    expect(markdownToHTML('正文\n1. b')).toBe('<p>正文</p><ol><li>b</li></ol>');
    expect(markdownToHTML('> a\n2. b')).toBe('<blockquote><p>a\n2. b</p></blockquote>');
  });

  it('bare markers cannot interrupt a paragraph', () => {
    // CommonMark 要求打断段落的列表首项非空，否则空标记会被当成正文吃掉，
    // 一段普通文字后面多出一个 `-` 或 `1.` 就会凭空拆出列表。
    expect(markdownToHTML('正文\n-')).toBe('<p>正文\n-</p>');
    expect(markdownToHTML('正文\n*')).toBe('<p>正文\n*</p>');
    expect(markdownToHTML('正文\n+')).toBe('<p>正文\n+</p>');
    // 标记后只有空白也是空项，同样不能打断段落。
    expect(markdownToHTML('正文\n- ')).toBe('<p>正文\n-</p>');
    expect(markdownToHTML('正文\n1.')).toBe('<p>正文\n1.</p>');
    // 引用里的惰性续行同理：空标记不结束引用。
    expect(markdownToHTML('> a\n*')).toBe('<blockquote><p>a\n*</p></blockquote>');
  });

  it('keeps a numbered line that cannot interrupt as part of the sentence', () => {
    // CommonMark only lets an ordered list interrupt a paragraph when it starts at
    // 1. Without that rule a wrapped line beginning with a number loses the number
    // outright — it is eaten as the list marker — and ordinary prose arriving from
    // the clipboard gets silently restructured. Every nesting depth has to honour
    // it, since each is reached by its own code path.
    expect(markdownToHTML('我家窗户是\n14. 门是 6')).toBe('<p>我家窗户是\n14. 门是 6</p>');
    expect(markdownToHTML('> 我家窗户是\n14. 门是 6')).toBe(
      '<blockquote><p>我家窗户是\n14. 门是 6</p></blockquote>'
    );
    expect(markdownToHTML('- 我家窗户是\n  14. 门是 6')).toBe(
      '<ul><li>我家窗户是\n14. 门是 6</li></ul>'
    );
    expect(markdownToHTML('- a\n  - 我家窗户是\n    14. 门是 6')).toBe(
      '<ul><li>a<ul><li>我家窗户是\n14. 门是 6</li></ul></li></ul>'
    );
  });

  it('still opens a list when the numbering starts a block of its own', () => {
    // Copying items 5-8 out of a longer list is a list, not a sentence.
    expect(markdownToHTML('5. 五\n6. 六')).toBe('<ol start="5"><li>五</li><li>六</li></ol>');
  });

  it('keeps a nested ordered run whose later markers are not 1', () => {
    // `2.` sits at the same depth as `1.`, so it is the next item rather than a
    // marker trying to interrupt the paragraph above it.
    expect(markdownToHTML('- 步骤\n  1. 先做\n  2. 再做')).toBe(
      '<ul><li>步骤<ol><li>先做</li><li>再做</li></ol></li></ul>'
    );
  });

  it('reads setext headings instead of splitting them into a paragraph and a rule', () => {
    expect(markdownToHTML('标题\n===')).toBe('<h1>标题</h1>');
    expect(markdownToHTML('标题\n---')).toBe('<h2>标题</h2>');
    // 前面没有段落时，单独的 `---` 仍然是分隔线。
    expect(markdownToHTML('---')).toBe('<hr>');
    // 多行段落整体成为标题。
    expect(markdownToHTML('第一行\n第二行\n===')).toBe('<h1>第一行\n第二行</h1>');
  });

  it('converts thematic breaks', () => {
    expect(markdownToHTML('---')).toBe('<hr>');
    expect(markdownToHTML('***')).toBe('<hr>');
    expect(markdownToHTML('- - -')).toBe('<hr>');
  });

  it('converts bullet and ordered lists', () => {
    expect(markdownToHTML('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(markdownToHTML('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
    // 更换 bullet 字符就算另一个列表：CommonMark 只在标记字符相同时认定
    // 同一个列表（`-`/`*`/`+` 是三种不同类型的标记）。
    expect(markdownToHTML('* a\n+ b')).toBe('<ul><li>a</li></ul><ul><li>b</li></ul>');
  });

  it('nests a list under the item it is indented beneath', () => {
    expect(markdownToHTML('- a\n  - b\n- c')).toBe(
      '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>'
    );
  });

  it('takes an indented line as a continuation of the item above it', () => {
    expect(markdownToHTML('- 第一行\n  接着写\n- 第二项')).toBe(
      '<ul><li>第一行\n接着写</li><li>第二项</li></ul>'
    );
  });

  it('switches list type when the marker changes', () => {
    expect(markdownToHTML('- a\n\n1. b')).toBe('<ul><li>a</li></ul><ol><li>b</li></ol>');
  });

  it('空行分隔的同层列表仍是同一个松散列表', () => {
    // 空行只让列表变松散，不该把它拆成两个列表：序列化器写出的松散列表正是
    // 这个形状，拆开后再往返会变成两段独立的列表。
    expect(markdownToHTML('- a\n\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(markdownToHTML('1. a\n\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
    // 连续空行只算一次分隔，不会把后面的项挤出列表。
    expect(markdownToHTML('- a\n\n\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
  });

  it('keeps an empty loose item without swallowing a thematic break', () => {
    expect(markdownToHTML('-\n\n- b')).toBe('<ul><li><p></p></li><li>b</li></ul>');
    expect(markdownToHTML('- a\n\n- - -')).toBe('<ul><li>a</li></ul><hr>');
  });

  it('空标记行后跟缩进文字时保留空首段', () => {
    // `-\n  text` 与 `-\n\n  text` 是同一个 Markdown 歧义：手写时通常只想表达
    // 一个段落，但序列化器用“空首段 + 第二段”表达 `<p></p><p>text</p>`，两者
    // 在源码上无法区分。这里锁定优先保住编辑器自身往返的语义。
    expect(markdownToHTML('-\n  text')).toBe('<ul><li><p></p><p>text</p></li></ul>');
    expect(markdownToHTML('-\n\n  text')).toBe('<ul><li><p></p><p>text</p></li></ul>');
  });

  it('空行后同层标记接回外层列表，不拆成两个列表', () => {
    // 空行只结束内层那个段落，外层的 run 仍然开放：`- c` 是外层列表的第二个
    // 项，而不是一个新列表。序列化器写出的外层松散列表正是这个形状。
    expect(markdownToHTML('- a\n  - b\n\n- c')).toBe(
      '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>'
    );
    // 有序列表同理：编号从外层 run 继续，而不是另起一个 start="2" 的列表。
    expect(markdownToHTML('1. a\n\n   - b\n\n2. c')).toBe(
      '<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>'
    );
    // 空行后回到同层的项与之前更深的项交错时，内容不丢、顺序不变。
    expect(markdownToHTML('- a\n  - b\n    - x\n\n- c\n  - d')).toBe(
      '<ul><li>a<ul><li>b<ul><li>x</li></ul></li></ul></li><li>c<ul><li>d</li></ul></li></ul>'
    );
    // 接回外层 run 的也可能是一个空标记项。
    expect(markdownToHTML('- a\n\n-')).toBe('<ul><li>a</li><li><p></p></li></ul>');
  });

  it('空行后换标记字符或分隔符仍拆成两个列表', () => {
    // 同一列表要求标记字符一致；`-` 与 `*` 是两个列表，空行不会把它们粘起来。
    expect(markdownToHTML('- a\n\n* b')).toBe('<ul><li>a</li></ul><ul><li>b</li></ul>');
    // 有序列表的判据是分隔符：`.` 与 `)` 不同即两个列表，第二段从 2 开始。
    expect(markdownToHTML('1. a\n\n2) b')).toBe('<ol><li>a</li></ol><ol start="2"><li>b</li></ol>');
  });

  it('starts a new list when a blank line returns to an outer level', () => {
    expect(markdownToHTML('  - deep\n\n- shallow')).toBe(
      '<ul><li>deep</li></ul><ul><li>shallow</li></ul>'
    );
  });

  it('still ends a list at a block that follows without a blank line', () => {
    expect(markdownToHTML('- a\n# H')).toBe('<ul><li>a</li></ul><h1>H</h1>');
  });

  it('keeps a loose ordered run after a marker switch', () => {
    // 空行前的列表已经切换到有序，空行后的 `2.` 应接在同一份有序列表上。
    expect(markdownToHTML('- a\n1. b\n\n2. c')).toBe(
      '<ul><li>a</li></ul><ol><li>b</li><li>c</li></ol>'
    );
  });

  it('keeps every item when the marker changes with no blank line between', () => {
    // Hand-written and model-written Markdown runs the two lists together. Each
    // run is its own list, and none of them may go missing.
    expect(markdownToHTML('- a\n1. b')).toBe('<ul><li>a</li></ul><ol><li>b</li></ol>');
    expect(markdownToHTML('1. one\n- two')).toBe('<ol><li>one</li></ol><ul><li>two</li></ul>');
    expect(markdownToHTML('- a\n1. b\n- c')).toBe(
      '<ul><li>a</li></ul><ol><li>b</li></ol><ul><li>c</li></ul>'
    );
  });

  it('同层 bullet 后接 ordered 仍是同一项的第二个子列表', () => {
    // `1. c` 与 `- b` 同处一层，都是 a 的子列表；换标记类型不该让它脱离 <li>
    // 变成顶层列表（序列化器写出的混合子列表正是这个形状）。
    expect(markdownToHTML('- a\n  - b\n  1. c')).toBe(
      '<ul><li>a<ul><li>b</li></ul><ol><li>c</li></ol></li></ul>'
    );
  });

  it('同层反复切换标记类型时每个 run 都留在父项里', () => {
    expect(markdownToHTML('- a\n  - b\n  1. c\n  - d')).toBe(
      '<ul><li>a<ul><li>b</li></ul><ol><li>c</li></ol><ul><li>d</li></ul></li></ul>'
    );
  });

  it('深层换标记类型只影响其所属的项', () => {
    // `1. c` 与 `- b` 同层（level 1），新的 ol 挂在 a 下，而不是混进 b 的子树。
    expect(markdownToHTML('- a\n  - b\n    1. x\n  1. c')).toBe(
      '<ul><li>a<ul><li>b<ol><li>x</li></ol></li></ul><ol><li>c</li></ol></li></ul>'
    );
  });

  it('顶层换标记类型仍结束当前列表', () => {
    // 只有 level 0 的类型切换才真的把列表断开。
    expect(markdownToHTML('- a\n  - b\n1. c')).toBe(
      '<ul><li>a<ul><li>b</li></ul></li></ul><ol><li>c</li></ol>'
    );
  });

  it('没有父项时保持顶层列表', () => {
    // 文档直接以缩进列表开头，这一层没有更浅的项可挂靠；换类型后仍是两个顶层列表。
    expect(markdownToHTML('  - deep\n  1. c')).toBe('<ul><li>deep</li></ul><ol><li>c</li></ol>');
  });

  it('这一层的第一个 run 也要挂回父项，否则会在块间被跳过', () => {
    // `c` 是 level 1 的首个项（没有同层前项）；若只挂回换类型的 run，后面的
    // `d` 会从 `b` 的末尾直接跳到自己的位置，把 `c` 整项跳过。
    expect(markdownToHTML('- a\n    1. b\n  - c')).toBe(
      '<ul><li>a<ol><li>b</li></ol><ul><li>c</li></ul></li></ul>'
    );
  });

  it('同层首个 run 与后续 run 都不丢项', () => {
    expect(markdownToHTML('- a\n    1. b\n  1. c\n  - d')).toBe(
      '<ul><li>a<ol><li>b</li></ol><ol><li>c</li></ol><ul><li>d</li></ul></li></ul>'
    );
    expect(markdownToHTML('- a\n  - b\n      1. y\n    2. z\n  1. n')).toBe(
      '<ul><li>a<ul><li>b<ol><li>y</li></ol><ol start="2"><li>z</li></ol></li></ul>' +
        '<ol><li>n</li></ol></li></ul>'
    );
    expect(markdownToHTML('  - x0\n      - x1\n    1. x2\n    - x3')).toBe(
      '<ul><li>x0<ul><li>x1</li></ul><ol><li>x2</li></ol><ul><li>x3</li></ul></li></ul>'
    );
  });

  it('空行后的同层换类型仍挂在父项下', () => {
    // 空行让列表变松散，但 `1. c` 与 `- b` 同层、同属 a；空行不结束父项。
    expect(markdownToHTML('- a\n  - b\n\n  1. c')).toBe(
      '<ul><li>a<ul><li>b</li></ul><ol><li>c</li></ol></li></ul>'
    );
  });

  it('随机混合嵌套列表：每个源 token 恰好出现一次且顺序不变', () => {
    // 挂回锚点一旦错位，renderList 会跨过一段项不渲染或重复渲染。用确定性
    // 伪随机生成大量混合嵌套输入，断言源 token 在 HTML 中恰好各出现一次，
    // 且顺序与源码一致。
    let seed = 0x2f6e2b1;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let round = 0; round < 200; round += 1) {
      const count = 1 + Math.floor(random() * 24);
      const lines: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const indent = ' '.repeat(Math.floor(random() * 4) * 2);
        // bullet 与从 1 开始的有序标记都能打断段落，因此每一行都必然是列表项。
        lines.push(`${indent}${random() < 0.5 ? '-' : '1.'} x${index}`);
      }
      const html = markdownToHTML(lines.join('\n'));
      // 每个源 token 恰好出现一次且顺序不变：只数 <li> 会让「丢一项 + 重复
      // 一项」互相抵消，查不出锚点错位。
      const tokens = Array.from(html.matchAll(/x(\d+)/g), (match) => Number(match[1]));
      expect(tokens).toEqual(Array.from({ length: count }, (_unused, index) => index));
    }
  });

  it('随机跨层空行列表：每个源 token 恰好出现一次且顺序不变', () => {
    // 空行后的标记可能接回任意一个仍开放的层，也可能因标记类型不同而另起
    // 列表。无论走哪条路径，源 token 都不能丢、不能乱序、不能重复。
    let seed = 0x51ed27a;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let round = 0; round < 200; round += 1) {
      const count = 1 + Math.floor(random() * 24);
      const lines: string[] = [];
      for (let index = 0; index < count; index += 1) {
        // 空行有时落在更深项之后，下一条同层标记就必须接回外层 run。
        if (index > 0 && random() < 0.4) lines.push('');
        const indent = ' '.repeat(Math.floor(random() * 4) * 2);
        lines.push(`${indent}${random() < 0.5 ? '-' : '1.'} x${index}`);
      }
      const html = markdownToHTML(lines.join('\n'));
      const tokens = Array.from(html.matchAll(/x(\d+)/g), (match) => Number(match[1]));
      expect(tokens).toEqual(Array.from({ length: count }, (_unused, index) => index));
    }
  });

  it('keeps an item that dedents below the level the run started at', () => {
    expect(markdownToHTML('  - deep\n- shallow')).toBe(
      '<ul><li>deep</li></ul><ul><li>shallow</li></ul>'
    );
  });

  it('converts a GFM table', () => {
    const md = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    expect(markdownToHTML(md)).toBe(
      '<table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr>' +
        '<tr><td><p>1</p></td><td><p>2</p></td></tr></tbody></table>'
    );
  });

  it('pads a short table row out to the header width', () => {
    expect(markdownToHTML('| a | b |\n| --- | --- |\n| 1 |')).toContain(
      '<tr><td><p>1</p></td><td><p></p></td></tr>'
    );
  });

  it('keeps an escaped pipe inside a table cell', () => {
    expect(markdownToHTML('| a |\n| --- |\n| x \\| y |')).toContain('<p>x | y</p>');
  });

  it('leaves a pipe line alone without a divider under it', () => {
    expect(markdownToHTML('| a | b |')).toBe('<p>| a | b |</p>');
  });

  it('normalises CRLF line endings', () => {
    expect(markdownToHTML('# a\r\n\r\nb')).toBe('<h1>a</h1><p>b</p>');
  });

  it('returns nothing for an empty document', () => {
    expect(markdownToHTML('')).toBe('');
    expect(markdownToHTML('   \n  \n')).toBe('');
  });

  it('keeps a hash that belongs to the heading text', () => {
    // 结束序列前面必须有空白；`C#` 里的井号属于标题。
    expect(markdownToHTML('## C#')).toBe('<h2>C#</h2>');
    expect(markdownToHTML('## closed ##')).toBe('<h2>closed</h2>');
    expect(markdownToHTML('# #')).toBe('<h1></h1>');
  });

  it('反转义标题文本结尾的井号', () => {
    // 先剥结束序列再反转义：否则 `\#` 会被当成结束序列的一部分一起吃掉。
    expect(markdownToHTML('## C \\#')).toBe('<h2>C #</h2>');
    expect(markdownToHTML('## \\#')).toBe('<h2>#</h2>');
    expect(markdownToHTML('## #\\#')).toBe('<h2>##</h2>');
    expect(markdownToHTML('## C \\# ##')).toBe('<h2>C #</h2>');
  });

  it('reads a bare list marker as an empty item', () => {
    // 块起始处没有段落可打断，空标记仍然是一个合法的空列表项。
    expect(markdownToHTML('-')).toBe('<ul><li><p></p></li></ul>');
    expect(markdownToHTML('-\n- 有字')).toBe('<ul><li><p></p></li><li>有字</li></ul>');
    expect(markdownToHTML('1. 一\n2.\n3. 三')).toBe(
      '<ol><li>一</li><li><p></p></li><li>三</li></ol>'
    );
  });

  it('produces schema-valid HTML for an empty item and an empty quote', () => {
    // `<li></li>` / `<blockquote></blockquote>` 会被 `insertContent` 的 schema
    // 校验拒绝（粘贴 Markdown 时直接抛 RangeError），必须补一个空段落。
    expect(markdownToHTML('- a\n-')).toBe('<ul><li>a</li><li><p></p></li></ul>');
    expect(markdownToHTML('> ')).toBe('<blockquote><p></p></blockquote>');
    expect(markdownToHTML('- >')).toBe('<ul><li><p></p><blockquote><p></p></blockquote></li></ul>');
  });

  it('starts a list item with a paragraph when its first block is an image', () => {
    // 列表项必须以段落开头；块级图片直接打头的内容序列不合法。
    expect(markdownToHTML('- ![](/a.png)')).toBe('<ul><li><p></p><img src="/a.png"></li></ul>');
    expect(markdownToHTML('- ![a](/a.png) rest')).toBe(
      '<ul><li><p></p><img src="/a.png" alt="a"> rest</li></ul>'
    );
    expect(markdownToHTML('- [![a](/a.png)](u)')).toBe(
      '<ul><li><p></p><a href="u"><img src="/a.png" alt="a"></a></li></ul>'
    );
  });

  it('keeps a code block’s indentation inside a list item', () => {
    const html = markdownToHTML('- 说明\n\n  ```py\n  def f():\n      return 1\n  ```');
    expect(html).toContain('<pre><code class="language-py">def f():\n    return 1</code></pre>');
  });

  it('列表项代码块中的两个空行不截断列表', () => {
    // PEP8 顶层函数之间就是两个空行：它们属于代码块正文，不是列表的分隔。
    const html = markdownToHTML('- 标题\n\n  ```py\n  a\n\n\n  b\n  ```\n');
    // 列表只有一个，且代码块整段落在同一个 <li> 里——列表若在 fence 前
    // 截断，<pre> 会跑到 </li> 外面，仅凭“含 <pre>”是查不出来的。
    expect(html.match(/<ul>/g)).toHaveLength(1);
    expect(html.match(/<pre>/g)).toHaveLength(1);
    expect(html).toMatch(/<li>[\s\S]*<pre>[\s\S]*<\/li>/);
    expect(html).toContain('a\n\n\nb');
  });

  it('keeps every hard break in a list item', () => {
    expect(markdownToHTML('- a  \n  b  \n  c')).toBe('<ul><li>a<br>b<br>c</li></ul>');
  });

  it('reads a fence whose info string carries attributes', () => {
    expect(markdownToHTML('```js title="app.js"\nconst a = 1;\n```\nafter')).toBe(
      '<pre><code class="language-js">const a = 1;</code></pre><p>after</p>'
    );
  });

  it('rejects only a backtick fence whose info contains a backtick', () => {
    // CommonMark 只对反引号围栏限制 info：出现 ` 就不是围栏。
    expect(markdownToHTML('```a`b\nx')).toBe('<p>```a`b\nx</p>');
    // 波浪号围栏的 info 可以含 ~，仍是代码块。
    expect(markdownToHTML('~~~a~b\nx')).toBe('<pre><code class="language-a~b">x</code></pre>');
  });

  it('keeps an indented continuation at the indent level it matches', () => {
    // 空行后 2 格缩进与外部项的内容列对齐：段落属于外部项，
    // 不能被最后那个更深的嵌套项吞掉（往返会改变层级）。
    const html = markdownToHTML('- a\n  1. b\n\n  para');
    expect(html).toContain('<li>a<ol><li>b</li></ol><p>para</p>');
    expect(html).not.toContain('<li>b<p>para</p>');
  });

  it('嵌套列表之后的段落保持在子列表之后', () => {
    expect(markdownToHTML('- a\n  1. b\n\n  para')).toBe(
      '<ul><li>a<ol><li>b</li></ol><p>para</p></li></ul>'
    );
  });

  it('空行后的缩进段落归内容列不超出它的最近一项', () => {
    // 归属按“内容列”而不是“当前仍开放的层”判断：`101. c` 关闭了更深的层，
    // 但 4 格缩进的段落仍然落在内容列为 4 的 b 里。用层级栈直接替代会把它
    // 错挂到 c 上，所以归属查询必须保留缩进比较。
    expect(markdownToHTML('100. a\n  - b\n101. c\n\n    para')).toBe(
      '<ol start="100"><li>a<ul><li>b<p>para</p></li></ul></li><li>c</li></ol>'
    );
  });

  it('没有内容列匹配时缩进段落归最后一项', () => {
    // 唯一项的内容列是 5（`100. `），3 格缩进小于它；此时没有可匹配的项，
    // 段落仍归最后一项，而不是丢掉。
    expect(markdownToHTML('100. a\n\n   para')).toBe('<ol start="100"><li>a<p>para</p></li></ol>');
  });

  it('非空行惰性续行归最内层项', () => {
    expect(markdownToHTML('- a\n  - b\n  hello')).toBe(
      '<ul><li>a<ul><li>b\nhello</li></ul></li></ul>'
    );
  });

  it('scans a long nested list in linear time', () => {
    // 每项都带一个更深的子项。用 16 倍输入的增长比而不是绝对耗时，避免不同
    // 机器 / 覆盖率插桩带来的波动；线性实现约 16 倍，平方级会远高于此。
    const sample = (items: number) =>
      '- root\n' +
      Array.from(
        { length: items },
        (_unused, index) => `  - item ${index}\n    - child ${index}`
      ).join('\n');

    markdownToHTML(sample(300)); // 预热，别让首次调用的解析开销压到小样本上
    const small = fastestParse(sample(1000));
    const large = fastestParse(sample(16000));

    expect(large).toBeLessThan(3000);
    // 16 倍输入，线性约 16 倍，二次方 256 倍。并行跑覆盖率时小样本可能被
    // 调度到接近 0，比值会被放大几倍；64 仍与 256 相差一个量级。
    expect(large / small).toBeLessThanOrEqual(64);
  });

  it('scans alternating sibling list types in linear time', () => {
    // 同层类型交替、每项再带更深子项：旧实现对每个换类型的项都要从最近同层
    // 项一路扫回顶层找 owner，四倍输入约十六倍耗时。
    const sample = (items: number) =>
      '- root\n' +
      Array.from(
        { length: items },
        (_unused, index) => `  ${index % 2 === 0 ? '-' : '1.'} item ${index}\n    - child ${index}`
      ).join('\n');

    markdownToHTML(sample(300));
    const small = fastestParse(sample(1000));
    const large = fastestParse(sample(16000));

    // 16 倍输入，线性约 16 倍，二次方 256 倍；64 与 256 仍差一个量级。
    expect(large / small).toBeLessThanOrEqual(64);
  });

  it('scans a long blank-separated nested list in linear time', () => {
    // 每项后面跟一个回到外层的缩进段落。归属查询要跳过此前所有更深项的
    // 缩进；旧实现对每次查询反向扫 `items`，项数翻倍耗时成四倍增长。
    const sample = (items: number) =>
      '- root\n' +
      Array.from(
        { length: items },
        (_unused, index) => `  - item ${index}\n\n  para ${index}`
      ).join('\n');

    markdownToHTML(sample(200)); // 预热，别让首次调用的解析开销压到小样本上
    const small = fastestParse(sample(1000));
    const large = fastestParse(sample(8000));

    // 8 倍输入、线性实现约 8 倍；二次方会到 64 倍。20 留 2.5 倍抖动余量
    // （Release 与 CI 并行跑时实测偶发 13 倍）。
    expect(large / small).toBeLessThanOrEqual(20);
  });

  it('scans a long alternating same-level list in linear time', () => {
    // 纯同层类型交替（没有更深子项），同样不能退回按 run 长度回溯。
    const sample = (items: number) =>
      '- root\n' +
      Array.from(
        { length: items },
        (_unused, index) => `  ${index % 2 === 0 ? '-' : '1.'} item ${index}`
      ).join('\n');

    markdownToHTML(sample(300));
    const small = fastestParse(sample(1000));
    const large = fastestParse(sample(16000));

    // 16 倍输入，线性实现约 16 倍，二次方会到 256 倍。阈值 40 是防抖动的
    // 余量（慢机器实测偶发 33 倍），不是性能目标。
    expect(large / small).toBeLessThanOrEqual(64);
  });

  it('scans unmatched emphasis delimiters in linear time', () => {
    // 从 Python 粘来的 `**kwargs`：几千个开标记，一个收标记都没有。旧实现的惰性
    // 正则对每个开标记都要扫到串尾，100KB 实测 2.6 秒。
    const sample = (kilobytes: number) =>
      '# 标题\n\n' + '**kwargs '.repeat(Math.floor((kilobytes * 1024) / 9));
    markdownToHTML(sample(4)); // 预热，别让首次调用的解析开销压到小样本上

    const measure = (kilobytes: number) => {
      const input = sample(kilobytes);
      let best = Infinity;
      for (let run = 0; run < 2; run += 1) {
        const started = performance.now();
        markdownToHTML(input);
        best = Math.min(best, performance.now() - started);
      }
      return best;
    };

    const small = measure(25);
    const large = measure(100);

    expect(large).toBeLessThan(500);
    // 线性算法随规模增长到约 4 倍；旧的二次方会到 16 倍。12 留 3 倍抖动余量，
    // 仍低于二次方。
    expect(large / small).toBeLessThanOrEqual(12);
  });

  it('consumes a long blank-line run inside a list in linear time', () => {
    // 旧实现每遇到一个空行都向前重扫剩余空行，空行后跟着缩进续行时又只消费
    // 一个空行，于是 N 个空行被扫 N 次：32000 个约 2.6 秒，80000 个约 16 秒。
    // 用绝对耗时而不是比值：线性实现是毫秒级，比值在亚毫秒样本上全是噪声。
    const input = '- a\n' + '\n'.repeat(80_000) + '  b';
    markdownToHTML(input); // 预热

    const started = performance.now();
    const html = markdownToHTML(input);
    const elapsed = performance.now() - started;

    expect(html).toContain('b');
    expect(elapsed).toBeLessThan(2000);
  });

  it('scans a long unmatched backtick run in linear time', () => {
    // 旧的惰性围栏正则会在这里耗时约 15 秒；一旦回归，会直接触发测试超时，
    // 而不只是产出错误的字符串。
    const run = '`'.repeat(4000);
    expect(markdownToHTML(`x ${run}`)).toBe(`<p>x ${run}</p>`);
  });
});
