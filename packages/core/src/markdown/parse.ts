import { isSafeImageUrl, isSafeLinkUrl } from '../utils/url';

/**
 * Markdown → HTML.
 *
 * HTML rather than ProseMirror nodes on purpose: the editor already knows how to
 * parse HTML into its own schema — including the figure/caption handling, the
 * table shape and the `language-` class on code blocks — so producing HTML reuses
 * all of it instead of duplicating that mapping in a second place. It also means
 * a host can hand the result straight to `setContent`.
 *
 * The dialect is CommonMark's common half plus GFM tables and strikethrough:
 * the subset this editor's schema can actually hold. Raw HTML in the source is
 * escaped rather than passed through — Markdown arriving from a paste buffer is
 * untrusted input, and the document's own sanitisers only cover what the schema
 * lets in.
 */

const escapeHTML = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Sentinel for parked HTML. A private-use code point, so it cannot collide with
 * anything a human typed — and it is stripped from the input before parsing, so
 * a crafted document cannot forge a placeholder and smuggle HTML past the escape.
 */
const MARK = '\uE000';
const PLACEHOLDER = /*#__PURE__*/ new RegExp(`${MARK}(\\d+)${MARK}`, 'g');

class Frozen {
  private readonly parts: string[] = [];

  /** Park finished HTML so no later rule can match inside it. */
  add(html: string): string {
    this.parts.push(html);
    return `${MARK}${this.parts.length - 1}${MARK}`;
  }

  /** Put the parked HTML back. Recursive: a link's HTML holds its label's. */
  resolve(text: string): string {
    return text.replace(PLACEHOLDER, (_match, index: string) =>
      this.resolve(this.parts[Number(index)])
    );
  }
}

/**
 * 命名实体表：只收录正文里常见的字符实体。
 *
 * 不做全量对照表——每个名字都要进主包，而 CommonMark 也允许未知实体按字面文本
 * 留给读者。表里没有的名字原样保留（随后被转义成显示等价的 `&amp;name;`）。
 */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  times: '×',
  divide: '÷',
  deg: '°',
  middot: '·',
  bull: '•',
  dagger: '†',
  sect: '§',
  para: '¶',
  cent: '¢',
  pound: '£',
  yen: '¥',
  euro: '€',
  // HTML5 给这几个常用实体保留了大写别名；混合大小写（`&Amp;`）不在规范内。
  AMP: '&',
  LT: '<',
  GT: '>',
  QUOT: '"',
  COPY: '©',
  REG: '®'
};

/**
 * `&#123;` / `&#x7B;` / `&amp;` 三种引用；名字长度以 HTML 规范的 31 字符为界。
 *
 * 导出源码供序列化器复用：它要把字面实体文本的 `&` 写成 `&amp;`，判定口径必须
 * 和解析器完全一致，否则源码模式一进一出就会丢字符。
 */
export const ENTITY_PATTERN = String.raw`&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));`;
const ENTITY = /*#__PURE__*/ new RegExp(ENTITY_PATTERN, 'g');

/**
 * 解码正文里的实体引用，解出的字符各自冻结成占位符。
 *
 * 冻结而不是直接写回正文，是因为解码必须早于文本转义、也早于强调配对：数字实体
 * 能解出 `*`、`<` 这类字符，直接落回正文会被当成强调定界符或 HTML 标签。占位符
 * 里没有 `&`，所以整趟只解一层——`&amp;lt;` 解出 `&lt;` 文本后不会再被扫到；
 * 未知名字保持原样。
 *
 * 全程只用字符串运算、不依赖 DOM，SSR 下同样可用。
 */
function decodeEntities(text: string, frozen: Frozen): string {
  return text.replace(ENTITY, (match, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name)) return match;
      return frozen.add(escapeHTML(NAMED_ENTITIES[name]));
    }
    const codePoint = decimal !== undefined ? Number(decimal) : Number.parseInt(hex!, 16);
    // CommonMark 把 0、代理区与超出 Unicode 上界的码点替换成 U+FFFD。
    const valid =
      codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
    return frozen.add(escapeHTML(valid ? String.fromCodePoint(codePoint) : '�'));
  });
}

// CommonMark 允许转义所有 ASCII 标点（`!`–`/`、`:`–`@`、`[`–`` ` ``、`{`–`~`）。
// 只列本方言用到的字符会漏掉 `\=`、`\<` 这类写法，源码模式里它们会原样留下反斜杠。
const BACKSLASH_ESCAPE = /\\([!-/:-@[-`{-~])/g;

/**
 * 从左到右一趟替换所有代码段。
 *
 * 直觉上的正则——惰性正文由等长反引号串包住——在长串上会退化成三次方：
 * 每种候选围栏长度都要回头扫描字符串剩余部分。粘进一段带几千个反引号的日志，
 * 主线程就会卡住几十秒。这里按长度给反引号串配对，每个长度只保留一个移动
 * 指针，整趟扫描是线性的。
 */
function replaceCodeSpans(text: string, frozen: Frozen): string {
  const runs: Array<{ start: number; length: number }> = [];
  for (let at = 0; at < text.length; ) {
    if (text[at] !== '`') {
      at += 1;
      continue;
    }
    const start = at;
    while (at < text.length && text[at] === '`') at += 1;
    runs.push({ start, length: at - start });
  }
  if (!runs.length) return text;

  const byLength = new Map<number, number[]>();
  runs.forEach((run, index) => {
    const list = byLength.get(run.length);
    if (list) list.push(index);
    else byLength.set(run.length, [index]);
  });

  const pointers = new Map<number, number>();
  let out = '';
  let cursor = 0;
  for (let index = 0; index < runs.length; ) {
    const run = runs[index];
    // 反斜杠只转义开头的反引号，不转义结尾的反引号；且只有奇数个前置反斜杠
    // 才算转义——`\\` 先互相转义成一个字面反斜杠，其后的反引号仍能开代码段。
    let backslashes = 0;
    for (let before = run.start - 1; before >= 0 && text[before] === '\\'; before -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 1) {
      index += 1;
      continue;
    }

    const list = byLength.get(run.length)!;
    let pointer = pointers.get(run.length) ?? 0;
    while (pointer < list.length && list[pointer] <= index) pointer += 1;
    pointers.set(run.length, pointer);

    const closer = list[pointer];
    if (closer === undefined) {
      index += 1;
      continue;
    }

    const closerRun = runs[closer];
    const body = text.slice(run.start + run.length, closerRun.start);
    // 两侧各一个空格是分隔符而不是内容——正因如此，代码段里才能放字面反引号。
    // 但全空白的代码段不能被剥，否则内容会变短（`   ` 只剩一个空格）。
    const inner =
      body.startsWith(' ') && body.endsWith(' ') && body.trim() !== '' ? body.slice(1, -1) : body;
    out += text.slice(cursor, run.start) + frozen.add(`<code>${escapeHTML(inner)}</code>`);
    cursor = closerRun.start + closerRun.length;
    index = closer + 1;
  }

  return out + text.slice(cursor);
}
/**
 * A bare link destination.
 *
 * CommonMark allows parentheses in one as long as they pair up, which is the
 * only reason `.../Ruby_(programming_language)` survives being written down.
 * Ending at the first `)` instead truncates the URL and spills its tail into the
 * paragraph. Backslash-escaped parens never reach here — `BACKSLASH_ESCAPE` has
 * already parked them as placeholders by the time links are scanned.
 *
 * Two levels of nesting, not arbitrary depth: a regex cannot count, and no real
 * URL nests deeper. Anything past that ends at the first unpaired `)`, exactly
 * as it does today. The two alternatives start on different characters, so the
 * engine never has a choice to backtrack over.
 */
const CHAR = String.raw`[^\s()]`;
const NESTED = String.raw`\((?:${CHAR}|\(${CHAR}*\))*\)`;
const DEST = String.raw`(?:${CHAR}|${NESTED})*`;
// 标题里的 `\"` 是转义引号，不能在这里结束标题——否则序列化器写出的整个链接/
// 图片都退回成字面文本。`\\.` 也接住手写的其他转义。
const TITLE = String.raw`(?:\s+"((?:\\.|[^"\\])*)")?`;
const TAIL = String.raw`${TITLE}\s*\)`;

// 标签本身由 `replaceNodes` 按方括号深度配对取出，这里只负责 `](` 之后的部分；
// sticky 锚定在闭合 `]` 的下一个字符上，和旧正则的 `\]\(` 等价。
const PARTS = /*#__PURE__*/ new RegExp(String.raw`\(\s*(<[^>]*>|${DEST})${TAIL}`, 'y');

/** `<...>` is the escape hatch for a URL containing spaces or parentheses. */
const bareUrl = (url: string) =>
  url.startsWith('<') && url.endsWith('>') ? url.slice(1, -1) : url;

/**
 * 标题里 `\"` 还原成字面引号。
 *
 * `\\` 不必在这里处理：`BACKSLASH_ESCAPE` 在链接扫描之前就把它换成了占位符，
 * 最终的 `Frozen.resolve` 会还原成一个反斜杠。
 */
const unescapeTitle = (title: string) => title.replace(/\\"/g, '"');

/**
 * 一趟扫描，替换某一类节点（图片 `![` 或链接 `[`）。
 *
 * 标签用方括号深度配对而不是 `[^\]]*`：`[see [1]](url)` 里第一个 `]` 属于
 * 内层方括号，提前截断会让整个链接退回字面文本。开括号压栈、闭括号弹栈，
 * 一趟扫描保持线性。
 *
 * 内层节点先命中并写入输出。若外层标签跨过了这段已产出的 HTML（链接不能
 * 嵌套链接，图片也不能嵌在自己的替代文本里），就放弃这次配对让外层退回
 * 字面文本——否则外层会用源码切片重拼一遍，把内层节点弄丢。
 */
function replaceNodes(
  text: string,
  image: boolean,
  render: (label: string, target: string, title: string | undefined, match: string) => string
): string {
  const openers: Array<{ at: number; image: boolean }> = [];
  let out = '';
  let cursor = 0;
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    if (char === '[') {
      // 紧邻的 `!` 决定这个方括号是图片标记还是普通链接。
      openers.push({ at, image: text[at - 1] === '!' });
      at += 1;
      continue;
    }
    if (char === ']') {
      const opener = openers.pop();
      if (opener && opener.image === image) {
        PARTS.lastIndex = at + 1;
        const parts = PARTS.exec(text);
        const start = opener.image ? opener.at - 1 : opener.at;
        if (parts && start >= cursor) {
          const end = at + 1 + parts[0].length;
          const label = text.slice(opener.at + 1, at);
          out +=
            text.slice(cursor, start) + render(label, parts[1], parts[2], text.slice(start, end));
          cursor = end;
          at = end;
          continue;
        }
      }
      at += 1;
      continue;
    }
    at += 1;
  }
  return out + text.slice(cursor);
}

/** 正则 `\S` 的逐字符版本；字符串结束不算一个非空白字符。 */
const isNonSpace = (text: string, at: number) => at < text.length && !/\s/.test(text[at]);

/** 正则 `\b` 使用的词字符集合。 */
const WORD_CHAR = /[0-9A-Za-z_]/;

interface EmphasisRule {
  /** 同一趟里可互相配对的定界符；同一位置最多命中一个。 */
  delimiters: readonly string[];
  /** 定界符之外的额外开标记条件，比如 `_` 的词边界。 */
  canOpen?: (text: string, at: number) => boolean;
  /** 定界符之外的额外收标记条件，比如 `_` 的词边界。 */
  canClose?: (text: string, at: number) => boolean;
  wrap: (inner: string) => string;
}

/**
 * 一趟线性扫描里完成一种强调的配对。
 *
 * 旧实现是四个惰性正则：每个开标记都要向后扫到串尾找收标记，一堆未配对的
 * 定界符就能把整段拖成 O(n²)。收标记的位置只由字符本身决定，与开标记无关，
 * 所以当前位置找不到合法收标记时，之后任何开标记也不可能找到——把它记下来
 * 直接跳过该类型。配对成功的区间不会再被扫描，整趟是线性的。
 */
function applyEmphasis(text: string, rule: EmphasisRule): string {
  const { delimiters, canOpen, canClose, wrap } = rule;

  const delimiterAt = (at: number): string | null => {
    for (const delimiter of delimiters) {
      if (text.startsWith(delimiter, at)) return delimiter;
    }
    return null;
  };

  const exhausted = new Set<string>();
  let out = '';
  let cursor = 0;
  for (let at = 0; at < text.length; at += 1) {
    const delimiter = delimiterAt(at);
    if (!delimiter || exhausted.has(delimiter)) continue;

    const contentAt = at + delimiter.length;
    // 开标记后必须紧跟非空白（正则里的 `(?=\S)`），否则这个定界符只是字面字符。
    if (!isNonSpace(text, contentAt)) continue;
    if (canOpen && !canOpen(text, at)) continue;

    // 正文至少一个字符，且结束前必须是非空白——收标记从 opener 之后第二个字符起找。
    let closer = -1;
    for (let end = contentAt + 1; end + delimiter.length <= text.length; end += 1) {
      if (
        text.startsWith(delimiter, end) &&
        isNonSpace(text, end - 1) &&
        (!canClose || canClose(text, end))
      ) {
        closer = end;
        break;
      }
    }

    if (closer === -1) {
      exhausted.add(delimiter);
      continue;
    }

    out += text.slice(cursor, at) + wrap(text.slice(contentAt, closer));
    cursor = closer + delimiter.length;
    at = cursor - 1; // 循环末尾的 `at += 1` 正好从收标记之后继续
  }
  return out + text.slice(cursor);
}

/**
 * Emphasis, strikethrough and hard breaks, over text that is already HTML-escaped
 * and may hold placeholders. Split out because a link label needs exactly this
 * and must not be run through the whole inline pass again — its code spans and
 * escapes are already parked, and re-escaping would show the reader `&lt;code&gt;`.
 */
function emphasize(escaped: string): string {
  let text = applyEmphasis(escaped, {
    delimiters: ['~~'],
    wrap: (inner) => `<s>${inner}</s>`
  });
  // Underscores keep their word-boundary rules, which is why they stay in
  // separate passes: `_` must not turn `snake_case_name` into italics.
  text = applyEmphasis(text, {
    delimiters: ['___'],
    wrap: (inner) => `<em><strong>${inner}</strong></em>`
  });
  text = applyEmphasis(text, {
    delimiters: ['__'],
    wrap: (inner) => `<strong>${inner}</strong>`
  });
  // A lone `_` only opens emphasis at a word boundary, so `snake_case_name`
  // stays a word rather than becoming italics with a stray underscore.
  text = applyEmphasis(text, {
    delimiters: ['_'],
    canOpen: (source, at) => at === 0 || !WORD_CHAR.test(source[at - 1]),
    canClose: (source, at) => at + 1 >= source.length || !WORD_CHAR.test(source[at + 1]),
    wrap: (inner) => `<em>${inner}</em>`
  });
  text = applyStarEmphasis(text);
  // Two trailing spaces: GFM's hard break.
  return text.replace(/ {2,}\n/g, '<br>');
}

/** One run of `*` delimiters, and the tags a match hangs on it. */
interface StarRun {
  /** Delimiters still unconsumed; the leftovers print literally. */
  length: number;
  canOpen: boolean;
  canClose: boolean;
  /** Opening tags, outermost first (a later match wraps an earlier one). */
  openTags: string[];
  /** Closing tags, innermost first. */
  closeTags: string[];
}

/**
 * Pair `*` delimiter runs the way CommonMark does.
 *
 * The old code ran `***`, `**` and `*` as three independent passes. That made
 * adjacent runs from different nodes ambiguous: the serializer emits `**a**`
 * and `*b*` side by side as `**a***b*`, and the `***` pass then reads the
 * shared boundary as one triple run, turning `b` into `em > strong`. Treating
 * a maximal run as one unit and consuming from whichever side the neighbour
 * needs keeps `**a***b***c**` reading as strong / em / strong.
 *
 * Runs are matched with a stack of openers. Every match consumes at least one
 * delimiter from the closer, and an exhausted opener is popped for good, so
 * the whole scan is linear — the same guarantee the failed `**kwargs` case
 * relies on.
 */
function applyStarEmphasis(text: string): string {
  const texts: string[] = [];
  const runs: StarRun[] = [];
  let cursor = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] !== '*') continue;
    let end = at;
    while (text[end] === '*') end += 1;
    const before = at > 0 ? text[at - 1] : '';
    const after = end < text.length ? text[end] : '';
    texts.push(text.slice(cursor, at));
    runs.push({
      length: end - at,
      // CommonMark's flanking rules reduce to these checks for `*`.
      canOpen: after !== '' && !/\s/.test(after),
      canClose: before !== '' && !/\s/.test(before),
      openTags: [],
      closeTags: []
    });
    cursor = end;
    at = end - 1;
  }
  texts.push(text.slice(cursor));

  const openers: number[] = [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    while (run.canClose && run.length > 0 && openers.length > 0) {
      const opener = runs[openers[openers.length - 1]];
      const use = opener.length >= 2 && run.length >= 2 ? 2 : 1;
      const tag = use === 2 ? 'strong' : 'em';
      // A later match is the outer one: its tag goes before the earlier open
      // and after the earlier close.
      opener.openTags.unshift(`<${tag}>`);
      run.closeTags.push(`</${tag}>`);
      opener.length -= use;
      run.length -= use;
      // Exhausted openers are popped here, so the stack never holds a zero run.
      if (opener.length === 0) openers.pop();
    }
    if (run.canOpen && run.length > 0) openers.push(index);
  }

  let out = texts[0];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    out +=
      run.closeTags.join('') + '*'.repeat(run.length) + run.openTags.join('') + texts[index + 1];
  }
  return out;
}

/**
 * Inline Markdown → HTML.
 *
 * Order is the whole game. Code spans bind tightest and take their content
 * verbatim, then escapes, then images and links — whose URLs must not be rescanned
 * for emphasis — and only then the emphasis run.
 */
export function inlineToHTML(source: string): string {
  const frozen = new Frozen();
  let text = source.split(MARK).join('');

  text = replaceCodeSpans(text, frozen);

  text = text.replace(BACKSLASH_ESCAPE, (_match, char: string) => frozen.add(escapeHTML(char)));

  text = replaceNodes(text, true, (alt, src, title, match) => {
    // 反斜杠转义先于链接扫描被换成占位符；协议检查必须看还原后的 URL，
    // 否则 `javascript\:alert(1)` 里的 `\:` 会以一个非 `:` 字符躲过白名单。
    const url = frozen.resolve(bareUrl(src));
    // 编辑器允许尚未选图的图片节点，序列化出来就是 `![]()`；空 destination
    // 必须还原成空 src 的图片节点，不能退回成字面文本而丢掉节点。
    if (!isSafeImageUrl(url)) return frozen.add(escapeHTML(match));
    const attrs = [`src="${escapeHTML(url)}"`];
    if (alt) attrs.push(`alt="${escapeHTML(decodeEntities(alt, frozen))}"`);
    if (title) attrs.push(`title="${escapeHTML(unescapeTitle(title))}"`);
    return frozen.add(`<img ${attrs.join(' ')}>`);
  });

  text = replaceNodes(text, false, (label, href, title, match) => {
    // 同图片：协议白名单必须检查转义还原后的 URL。
    const url = frozen.resolve(bareUrl(href));
    if (!url || !isSafeLinkUrl(url)) return frozen.add(escapeHTML(match));
    const attrs = [`href="${escapeHTML(url)}"`];
    if (title) attrs.push(`title="${escapeHTML(unescapeTitle(title))}"`);
    // 链接文字走和正文相同的实体规则；destination 与 title 保持原样。
    return frozen.add(
      `<a ${attrs.join(' ')}>${emphasize(escapeHTML(decodeEntities(label, frozen)))}</a>`
    );
  });

  return frozen.resolve(emphasize(escapeHTML(decodeEntities(text, frozen))));
}

/* Block level ---------------------------------------------------------------- */

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*(.*?)\s*$/;

/**
 * 判断一行是否为围栏起始行；info 字符串仍含围栏字符时返回 null。
 *
 * CommonMark 允许起始串后面跟任意文本——`js title="app.js"` 就是静态站点生成器
 * 携带属性的写法——但反引号围栏的 info 里再出现反引号，就不再是围栏了。
 */
function fenceMatch(line: string): RegExpExecArray | null {
  const match = FENCE.exec(line);
  if (!match) return null;
  // CommonMark 只禁止反引号围栏的 info 含反引号；波浪号围栏的 info 允许 ~。
  return match[1][0] === '~' || !match[2].includes('`') ? match : null;
}
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const BLOCKQUOTE = /^ {0,3}> ?(.*)$/;
// 没有内容的标记仍然是一个列表项——序列化空列表项时只写光秃秃的标记，
// 往返解析必须能把它读回来。这条放宽只覆盖块起始与空行后的空项：挂在段落行
// 下的嵌套空项无法打断段落（CommonMark），往返由序列化器的双换行
// （`- a\n\n  -`）保证。
const BULLET = /^(\s*)([-*+])(?:\s+(.*))?$/;
const ORDERED = /^(\s*)(\d{1,9})[.)](?:\s+(.*))?$/;
const TABLE_DIVIDER = /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/;
/**
 * 一个段落的内容全是图片（`inlineToHTML` 的产物）。
 *
 * 图片是块节点：再包一层 `<p>` 会被 ProseMirror 提出段落、留下一个空段落，
 * 源码模式一进一出就多出一段。裸 `<img>` 对行内图片的 schema 也安全——
 * 解析器会自动把它包回段落（被 `<a>` 包住的图片则不能裸写：行内 schema 下
 * 链接会跟着段落一起丢，交给下方按 schema 兜底）。
 */
const IMAGE_ONLY = /^(?:<img [^>]*>)+$/;
/** 首块是图片（可能被链接包住）：列表项必须先用空段落打头。 */
const LEADING_IMAGE = /^(?:<a [^>]*>)*<img[\s>]/;

const isBlank = (line: string) => !line.trim();

/**
 * Does this line open a block of its own, ending the lazy continuation of the
 * quote above it?
 *
 * An ordered list only counts when it starts at 1, per CommonMark — otherwise a
 * sentence that happens to wrap onto `2. ` would be cut in half.
 *
 * Thematic breaks are deliberately absent: breaking the quote there would swap
 * one wrong reading for another rather than fix anything.
 */
function endsLazyQuote(line: string): boolean {
  return (
    isBlank(line) || HEADING.test(line) || fenceMatch(line) !== null || canInterruptParagraph(line)
  );
}

/**
 * 这一行能否打断正在书写的段落。
 *
 * CommonMark 要求打断段落的列表首项非空：`foo\n-` 里的 `-` 只是正文的下一行，
 * 不是列表。BULLET/ORDERED 为了读回序列化器写出的空列表项而放宽成可匹配裸
 * 标记，所以这里必须单独判断标记后是否还有内容，否则段落末尾的 `-`、`*`、`1.`
 * 会被凭空拆成空列表。有序标记仍要求序号为 1。
 */
function canInterruptParagraph(line: string): boolean {
  const bullet = BULLET.exec(line);
  if (bullet) return Boolean(bullet[3]);
  const ordered = ORDERED.exec(line);
  return ordered !== null && ordered[2] === '1' && Boolean(ordered[3]);
}

/** Split a pipe-table row, honouring `\|` inside a cell. */
function tableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cell = '';
  for (let index = 0; index < trimmed.length; index++) {
    if (trimmed[index] === '\\' && trimmed[index + 1] === '|') {
      cell += '|';
      index++;
      continue;
    }
    if (trimmed[index] === '|') {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += trimmed[index];
  }
  cells.push(cell.trim());
  return cells;
}

/** Depth of a list marker, in nesting levels rather than columns. */
const indentOf = (spaces: string) => Math.floor(spaces.replace(/\t/g, '    ').length / 2);

/**
 * 只去掉列表标记占用的续行缩进，不多去一格。
 *
 * 列表项里的代码块缩进在标记之后；整行 trim（此前的做法）会吃掉代码自己的
 * 缩进。末尾空白也保留——换行前的两个空格是硬换行。
 */
const stripIndent = (line: string, width: number) =>
  line.replace(new RegExp(`^[ \\t]{0,${width}}`), '');

/**
 * 标记的“同一列表”判据。bullet 取字符，ordered 取 `.` / `)` 分隔符；数字只
 * 决定起始序号，不影响列表是否连续。
 *
 * 分隔符在正则里是字符类 `[.)]`，没有捕获组；按“缩进 + 数字”的长度定位它。
 */
const markerOf = (
  bullet: RegExpExecArray | null,
  ordered: RegExpExecArray | null,
  line: string
): string => (bullet ? bullet[2] : line[ordered![1].length + ordered![2].length]);

/**
 * 列表项内容的一块，按源码顺序保存。
 *
 * 续行/空行段落与嵌套列表在源码里可能交错（`- a\n  1. b\n\n  para`），只有
 * 记住块的出现顺序，渲染时才能把列表之后的段落放回列表后面，而不是统一把
 * 嵌套列表追加到末尾。
 */
type ListBlock =
  | { kind: 'lines'; lines: string[] }
  /** 嵌套列表的第一项在扁平 `items` 数组中的下标。 */
  | { kind: 'list'; from: number };

interface ListItem {
  level: number;
  ordered: boolean;
  /**
   * 标记本身：bullet 的字符（`-`/`*`/`+`）或 ordered 的分隔符（`.`/`)`）。
   *
   * CommonMark 认定同一个列表的条件是标记“同型且同字符”，只比 `ordered`
   * 会把 `- a\n\n* b` 粘成一个列表，也会让空行后的 `2) b` 续上 `.` 列表。
   */
  marker: string;
  /** 标记的序号；只有有序列表的第一项用得到。 */
  number: number;
  /** 该项内容的完整缩进：祖先缩进 + 标记宽度。 */
  indent: number;
  blocks: ListBlock[];
}

/**
 * 缩进匹配的最深项：续行属于内容列不超过它的最近一项。
 *
 * 不能无条件取最后一项——最后一项可能是更深的嵌套项，空行后的外层续段落
 * 会被它吞掉，往返后段落从外层移进内层。
 *
 * 归属也不能只查 `levelStack`：层级按“2 空格一层”近似划分，而有序列标记的
 * 内容列随编号位数变宽（`100. ` 比 `  - ` 还宽），深层项的缩进可能反而更小；
 * 被更浅项截断层级栈的项也仍可能是空行段落的合法所有者。
 *
 * 于是这里维护一个“从后往前看缩进严格更小”的单调栈：后来项的内容列不小于
 * 栈顶时，任何阈值下它都比栈顶更晚命中，把栈顶直接压掉。栈顶始终是最后创建
 * 的一项，栈内缩进严格递增，归属查询改为二分，不再随项数反向扫描。
 */
function ownerOf(stack: ListItem[], line: string): ListItem {
  const spaces = /^\s*/.exec(line)![0].length;
  let low = 0;
  let high = stack.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (stack[middle].indent <= spaces) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  // 没有内容列不超过该行的项时（如唯一的 `100. ` 内容列是 5，而段落只缩进
  // 3 格），仍归最后一项——单调栈栈顶就是最后创建的一项。
  return found === -1 ? stack[stack.length - 1] : stack[found];
}

/** 把新项并入归属单调栈：压掉缩进不小于它的旧项。 */
function trackOwner(stack: ListItem[], item: ListItem) {
  while (stack.length && stack[stack.length - 1].indent >= item.indent) stack.pop();
  stack.push(item);
}

/** 某一层当前的最近一项，以及它所在 run 的父项（顶层 run 没有父项）。 */
interface LevelState {
  item: ListItem;
  owner: ListItem | undefined;
}

/**
 * 当前层 run 的父项。
 *
 * 同一层已经有 run 时，新 run 与它同属一个父项，直接取那一层的 owner；这一层
 * 还没有项时（跳级缩进后第一次落到这一层），最近一个更浅层的项就是父项。
 *
 * 只看层级栈、不反向扫 `items`：同层类型交替的长列表如果每次换类型都重扫整段，
 * 会退化成平方级；这里每项最多只看当前嵌套深度。没有更浅的项（文档直接以
 * 缩进列表开头）时返回 undefined，交给顶层 drain 按并列列表渲染。
 */
function ownerAt(state: Array<LevelState | undefined>, level: number): ListItem | undefined {
  for (let depth = level; depth >= 0; depth--) {
    const entry = state[depth];
    if (!entry) continue;
    return depth === level ? entry.owner : entry.item;
  }
  return undefined;
}

/** Render one run of same-level items, recursing into anything indented deeper. */
function renderList(items: ListItem[], from: number): { html: string; next: number } {
  const { level, ordered, marker } = items[from];
  const parts: string[] = [];
  let index = from;

  while (
    index < items.length &&
    items[index].level === level &&
    items[index].ordered === ordered &&
    items[index].marker === marker
  ) {
    const item = items[index];
    let body = '';
    let consumed = index;
    item.blocks.forEach((block, position) => {
      if (block.kind === 'lines') {
        // 只有首块是紧凑的：`<li>` 直接以文本开头，后续段落仍要包 `<p>`。
        body += blocksToHTML(block.lines, position === 0);
        return;
      }
      const nested = renderList(items, block.from);
      // 空首段后直接跟子列表时，`<li>` 同样缺一个开头的段落；listItem 的
      // 内容表达式要求以段落开头，否则 ProseMirror 会把子列表挪出列表项。
      if (!body) body += '<p></p>';
      body += nested.html;
      consumed = nested.next - 1;
    });
    // 空列表项也要满足 `listItem: paragraph block*`：光写 `<li></li>` 会被
    // `insertContent` 的 schema 校验拒绝（粘贴 Markdown 时直接抛 RangeError）。
    parts.push(`<li>${body || '<p></p>'}</li>`);
    index = consumed + 1;
  }

  const tag = ordered ? 'ol' : 'ul';
  const start = ordered && items[from].number !== 1 ? ` start="${items[from].number}"` : '';
  return { html: `<${tag}${start}>${parts.join('')}</${tag}>`, next: index };
}

/**
 * A run of lines → HTML.
 *
 * `tight` is the list-item case: the item's first paragraph is emitted bare, so
 * `<li>` holds text rather than a nested `<p>` — which is what ProseMirror's
 * listItem expects when it parses this back.
 */
function blocksToHTML(lines: string[], tight = false): string {
  const html: string[] = [];
  let buffer: string[] = [];
  let index = 0;
  // 紧凑项首行是空的：它可能是序列化器为“空首段 + 后续块”写出的标记行
  // （如 `-\n  ---`），也可能是手写或粘贴的 `-\n  text`。两者在 Markdown
  // 层面无法区分（手写通常只想表达一个段落），这里选择优先保住编辑器自身
  // 的往返——`<p></p><p>text</p>` 序列化后同样是 `-\n  text`。此后内容都按
  // 第二个块处理，不能再裸写：listItem 要求以段落开头，否则 ProseMirror
  // 会把块级内容（图片、表格、分隔线）从 `<li>` 里挪出去。
  const emptyFirstParagraph = tight && isBlank(lines[0]);

  const flush = () => {
    const text = buffer.join('\n').trim();
    buffer = [];
    if (!text) return;
    const inner = inlineToHTML(text);
    const blockImages = IMAGE_ONLY.test(inner);
    if (tight && !html.length) {
      // 列表项必须以段落开头。首行若是块级图片（`- ![](...)`，可能整体被链接
      // 包住），先补一个空段落，否则 `insertContent` 会拒绝 `<image, …>` 这个
      // 内容序列。
      if (emptyFirstParagraph || LEADING_IMAGE.test(inner)) html.push('<p></p>');
      html.push(emptyFirstParagraph && !blockImages ? `<p>${inner}</p>` : inner);
      return;
    }
    html.push(blockImages ? inner : `<p>${inner}</p>`);
  };

  // 列表项内容表达式是 `paragraph block*`：块不能打头，所以紧凑项里的第一个
  // 块前面要补一个空段落，否则它会被解析到 `<li>` 外面。
  const pushBlock = (element: string) => {
    if (tight && !html.length) html.push('<p></p>');
    html.push(element);
  };

  while (index < lines.length) {
    const line = lines[index];

    if (isBlank(line)) {
      flush();
      index += 1;
      continue;
    }

    const fence = fenceMatch(line);
    if (fence) {
      flush();
      const closing = new RegExp(
        `^\\s{0,3}${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`
      );
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !closing.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      index += 1; // the closing fence, or one past the end for an unterminated block
      const info = fence[2].split(/\s+/)[0];
      const language = info ? ` class="language-${escapeHTML(info)}"` : '';
      pushBlock(`<pre><code${language}>${escapeHTML(body.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      // 只有与正文之间有空白分隔时，结尾的井号串才是结束序列；`C#` 末尾的
      // 井号属于标题本身。整行只有井号则是空标题（`# #`）。
      const raw = heading[2];
      const text = /^#+[ \t]*$/.test(raw) ? '' : raw.replace(/[ \t]+#+[ \t]*$/, '').trimEnd();
      pushBlock(`<h${level}>${inlineToHTML(text)}</h${level}>`);
      index += 1;
      continue;
    }

    // setext 标题：非空段落后面跟一行 `===`/`---`。必须排在 HR 之前——`---`
    // 紧跟在段落下方时是标题下划线，不是分隔线。
    // 下划线至少两个字符：单个 `-`/`=` 保持正文，避免把粘贴里孤零零的列表
    // 标记误读成标题（仓库既有的「裸标记不打断段落」约定）。
    const setext = /^ {0,3}(={2,}|-{2,})\s*$/.exec(line);
    if (setext && buffer.length) {
      const level = setext[1][0] === '=' ? 1 : 2;
      const text = buffer.join('\n').trim();
      buffer = [];
      pushBlock(`<h${level}>${inlineToHTML(text)}</h${level}>`);
      index += 1;
      continue;
    }

    if (HR.test(line)) {
      flush();
      pushBlock('<hr>');
      index += 1;
      continue;
    }

    if (BLOCKQUOTE.test(line)) {
      flush();
      const body: string[] = [];
      while (index < lines.length) {
        const quoted = BLOCKQUOTE.exec(lines[index]);
        if (quoted) {
          body.push(quoted[1]);
          index += 1;
          continue;
        }
        // A plain line under a quote is a lazy continuation of it; a blank line or
        // a block of its own ends the quote.
        if (endsLazyQuote(lines[index])) break;
        body.push(lines[index]);
        index += 1;
      }
      // 空引用同样要满足 `blockquote: block+`。
      pushBlock(`<blockquote>${blocksToHTML(body) || '<p></p>'}</blockquote>`);
      continue;
    }

    // A pipe table is only a table if its divider is on the very next line.
    if (line.includes('|') && index + 1 < lines.length && TABLE_DIVIDER.test(lines[index + 1])) {
      flush();
      const header = tableCells(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && !isBlank(lines[index]) && lines[index].includes('|')) {
        rows.push(tableCells(lines[index]));
        index += 1;
      }
      const cell = (tag: string, value: string) => {
        const inner = inlineToHTML(value);
        // 图片是块节点，单元格里不能再包段落；行内图片的 schema 由解析器兜底。
        return IMAGE_ONLY.test(inner)
          ? `<${tag}>${inner}</${tag}>`
          : `<${tag}><p>${inner}</p></${tag}>`;
      };
      const head = `<tr>${header.map((value) => cell('th', value)).join('')}</tr>`;
      const body = rows
        .map((row) => {
          const filled = Array.from({ length: header.length }, (_unused, i) => row[i] ?? '');
          return `<tr>${filled.map((value) => cell('td', value)).join('')}</tr>`;
        })
        .join('');
      pushBlock(`<table><tbody>${head}${body}</tbody></table>`);
      continue;
    }

    if (
      (BULLET.test(line) || ORDERED.test(line)) &&
      (!buffer.length || canInterruptParagraph(line))
    ) {
      flush();
      const items: ListItem[] = [];
      // 每层当前的最近项及其 run 的父项。建项时同步维护：同层类型切换时能
      // O(1) 取到父项，不必反向扫描 items。创建更浅的项会截断更深的层——
      // 那些子树已经结束，之后重新缩进时要按新父项重新计算。
      const levelStack: Array<LevelState | undefined> = [];
      // 空行后缩进段落的归属栈：缩进严格递增的单调栈，查询时二分。
      const ownerStack: ListItem[] = [];
      // 正在写入的续行目标。空行后的缩进段落可能回到外层项，此时它不等于最后
      // 一项（非空行惰性续行才无条件归最后一项）。
      let activeIndent = 0;
      let activeLines: string[] = [];
      // 上一项的段落是否已经结束（列表内部吞掉的空行，或空标记项）。段落结束
      // 后，不以 1 开头的有序标记才能开始一个嵌套列表。
      let trailingBlank = false;
      while (index < lines.length) {
        const afterBlank = trailingBlank;
        trailingBlank = false;
        const bullet = BULLET.exec(lines[index]);
        const ordered = bullet ? null : ORDERED.exec(lines[index]);
        const match = bullet ?? ordered;
        if (match) {
          const level = indentOf(match[1]);
          const previous = items[items.length - 1];
          // 缩进超过上一项的标记会开启嵌套列表，但仅当它能打断该项正在书写的
          // 段落时才行。不以 1 开头的有序标记做不到——除非空行已经结束了那个
          // 段落；序列化器正是用这种方式写出编号从别处开始的嵌套列表。
          const opensNested = previous !== undefined && level > previous.level;
          if (!opensNested || afterBlank || canInterruptParagraph(lines[index])) {
            const numberText = ordered?.[2] ?? '1';
            const indent = match[1].length + (ordered ? numberText.length + 2 : 2);
            const contentLines: string[] = [match[3] ?? ''];
            const item: ListItem = {
              level,
              ordered: !bullet,
              marker: markerOf(bullet, ordered, lines[index]),
              number: Number(numberText),
              indent,
              blocks: [{ kind: 'lines', lines: contentLines }]
            };
            // 同层换标记类型或这一层首次出现：新 run 必须作为父项的一块挂回去，
            // 否则 drain 只看到类型变化就会把它当作顶层列表吐出去，`<li>` 里
            // 就只剩第一种列表；而跳过首个 run 则会让后面的块跨过它，整项丢失。
            // 只有顶层（level 0）换类型才真的结束列表。
            // 父项与“是否延续上一个 run”都从层级栈里取，同层类型交替时是 O(1)。
            // 换 bullet 字符/有序分隔符同样开启新 run（CommonMark 的列表判据）。
            const owner = opensNested
              ? previous
              : level > 0
                ? ownerAt(levelStack, level)
                : undefined;
            const run = levelStack[level]?.item;
            const continuesRun =
              run !== undefined && run.ordered === item.ordered && run.marker === item.marker;
            const from = items.length;
            items.push(item);
            trackOwner(ownerStack, item);
            if (previous && opensNested) {
              // 嵌套列表作为父项块序列中的一块，渲染时落在它前面的内容之后。
              previous.blocks.push({ kind: 'list', from });
            } else if (level > 0 && owner && !continuesRun) {
              // 同一父项下的下一个子列表，按源码顺序排在前一个子列表之后。
              owner.blocks.push({ kind: 'list', from });
            }
            levelStack.length = level + 1;
            levelStack[level] = { item, owner };
            activeIndent = indent;
            activeLines = contentLines;
            // 空标记项没有正在书写的段落：紧跟其后的缩进标记可以直接开始嵌套
            // 列表，哪怕它不是以 1 开头的有序标记。
            trailingBlank = contentLines[0] === '';
            index += 1;
            continue;
          }
        }
        // An indented line under an item is a continuation of it.
        // 非空行续行是惰性续行：CommonMark 不看缩进，它属于最内层项（当前正在
        // 写的那一项）。按缩进挂靠会把 `- a\n  - b\n  hello` 的 hello 赶到外层。
        if (!isBlank(lines[index]) && /^\s{2,}/.test(lines[index])) {
          activeLines.push(stripIndent(lines[index], activeIndent));
          index += 1;
          continue;
        }
        // A blank line followed by an indented line is the *inside* of a loose
        // item — the separator between two blocks of the same bullet — not the
        // end of the list. Breaking here is what let a second paragraph escape
        // its item and become a top-level block, splitting the list around it
        // and growing a blank line either side on the way back out.
        // 空行后面可能还跟着空行：代码块正文（PEP8 的顶层函数之间就是两个空行）
        // 和松散列表都会这么写。只看紧邻一行会把整段误判成列表结束，所以跳过
        // 连续空行，由第一个非空行的缩进决定它是否仍属于某项的内容。每次循环
        // 仍只消费一个空行，块边界不会被一次吞掉。
        let nextAt = index + 1;
        while (nextAt < lines.length && isBlank(lines[nextAt])) nextAt += 1;
        const next = lines[nextAt] ?? '';
        if (isBlank(lines[index]) && /^\s{2,}\S/.test(next)) {
          // 空行属于它后面那一行的所有者，而不是最后一个（可能更深的）项。
          const owner = ownerOf(ownerStack, next);
          const tail = owner.blocks[owner.blocks.length - 1];
          let blockLines: string[];
          if (tail.kind === 'lines') {
            blockLines = tail.lines;
          } else {
            // 嵌套列表之后的段落另起一块，渲染时才会排在子列表后面。
            blockLines = [];
            owner.blocks.push({ kind: 'lines', lines: blockLines });
          }
          // 整段空行一次推进去：逐个消费会让同一段空行被反复向前扫描，
          // 在空行后接缩进续行时退化成 O(N²)。
          for (let blank = index; blank < nextAt; blank += 1) blockLines.push('');
          activeIndent = owner.indent;
          activeLines = blockLines;
          trailingBlank = true;
          index = nextAt;
          continue;
        }
        // 空行不结束列表：它只让列表变松散（`- a\n\n- b`）。向前看第一个非空
        // 行，只有它是仍开放的那一层的同型同字符标记时才继续；换字符、换分隔
        // 符、或退回更外层的不匹配标记都是新列表。`- - -` 是分隔线，不能被
        // 当成下一个项。
        if (isBlank(lines[index])) {
          let lookahead = index + 1;
          while (lookahead < lines.length && isBlank(lines[lookahead])) lookahead += 1;
          const following = lines[lookahead] ?? '';
          const nextBullet = BULLET.exec(following);
          const nextOrdered = nextBullet ? null : following ? ORDERED.exec(following) : null;
          const nextMatch = nextBullet ?? nextOrdered;
          if (nextMatch && !HR.test(following)) {
            const level = indentOf(nextMatch[1]);
            const ordered = nextBullet === null;
            const marker = markerOf(nextBullet, nextOrdered, following);
            // 与层级栈里仍开放的那一层比较，而不是 `items` 的末尾：空行前可能
            // 刚写过更深的嵌套项，末尾项并不代表空行之后回到的那一层。命中即把
            // 这一层接回同一个 run；更深的项已经作为子树挂在父项上，截断层级
            // 栈不会动它们。取栈是 O(1)，不回头扫 items。
            const open = levelStack[level];
            if (open && open.item.ordered === ordered && open.item.marker === marker) {
              const numberText = nextOrdered?.[2] ?? '1';
              const indent = nextMatch[1].length + (nextOrdered ? numberText.length + 2 : 2);
              const contentLines: string[] = [nextMatch[3] ?? ''];
              const item: ListItem = {
                level,
                ordered,
                marker,
                number: Number(numberText),
                indent,
                blocks: [{ kind: 'lines', lines: contentLines }]
              };
              items.push(item);
              trackOwner(ownerStack, item);
              levelStack.length = level + 1;
              levelStack[level] = { item, owner: open.owner };
              activeIndent = indent;
              activeLines = contentLines;
              trailingBlank = contentLines[0] === '';
              // 连续空行只是同一个分隔，一起跳过。
              index = lookahead + 1;
              continue;
            }
          }
        }
        break;
      }
      // `renderList` renders one homogeneous run and reports where it stopped —
      // it gives up at the first item whose level or marker type differs. Draining
      // the rest is what keeps a bullet list followed straight by an ordered one,
      // with no blank line between them, from losing every item after the switch.
      for (let cursor = 0; cursor < items.length; ) {
        const run = renderList(items, cursor);
        html.push(run.html);
        cursor = run.next;
      }
      continue;
    }

    buffer.push(line);
    index += 1;
  }

  flush();
  return html.join('');
}

/**
 * Convert a Markdown document to HTML the editor can parse.
 *
 * Feed the result to `setContent`, or to a paste handler — the schema's own parse
 * rules take it from there.
 */
export function markdownToHTML(markdown: string): string {
  return blocksToHTML(markdown.replace(/\r\n?/g, '\n').split('\n'));
}
