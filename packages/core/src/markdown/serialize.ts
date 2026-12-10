import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model';
import { ENTITY_PATTERN } from './parse';

/**
 * ProseMirror document → Markdown.
 *
 * Deliberately not `prosemirror-markdown`: that package serialises *its own*
 * schema, and this one has tables, figures and columns it has never heard of.
 * A converter written against the schema we actually ship is both smaller and
 * lossless for the nodes we care about.
 *
 * Anything Markdown cannot express degrades rather than disappears — a column
 * row becomes its columns' blocks in order, an underline becomes plain text.
 * Losing the layout is acceptable; losing the words is not.
 */

/**
 * Characters that would otherwise be read back as syntax.
 *
 * `~` earns its place twice over: a bare `~~x~~` comes back as a strikethrough
 * nobody applied, and a paragraph of `~~~` opens a fenced code block that eats
 * the rest of the document on the way in.
 */
const INLINE_ESCAPE = /([\\`*_[\]~])/g;

/**
 * 与解析器共用的实体语法（见 `parse.ts`）。
 *
 * 命中的 `&` 是字面文本里“看起来像实体”的起始：不转义的话，源码模式再解析时
 * 会把它解码成对应字符（`&amp;` → `&`），一进一出就丢字符。普通 `&` 不匹配，
 * 不制造无谓的转义噪声。代码段不走 `escapeInline`，link destination 也不走它。
 */
const ENTITY_REFERENCE = /*#__PURE__*/ new RegExp(ENTITY_PATTERN, 'g');

/**
 * Markdown that only bites at the start of a line.
 *
 * `:` 是表格分隔行；`=` 是 setext 标题下划线——段落里的一行 `===` 会被读成
 * 上一行的标题下划线，整段结构当场改变。
 */
const LEADING_SYMBOL = /^(\s*)([#>+\-|:=])/;
const LEADING_NUMBER = /^(\s*)(\d+)([.)])/;

/**
 * 标题文本里会被 Markdown 当成语法的尾部井号。
 *
 * ATX 标题把“空白 + 井号串”读作结束序列，把整行只有井号读作空标题——两种
 * 写法都会静默吞掉作者写的 `#`。`C#` 这类前面不是空白的井号不属于语法，
 * 保持原样。
 */
const HEADING_TRAILING_HASH = /(^|[ \t])#+$/;

function escapeInline(text: string): string {
  return text
    .replace(ENTITY_REFERENCE, (match) => `&amp;${match.slice(1)}`)
    .replace(INLINE_ESCAPE, '\\$1');
}

/**
 * Neutralise a marker that only carries meaning at the start of a line.
 *
 * For a numbered marker the backslash goes before the *punctuation*: `\1.` is not
 * a valid escape — Markdown only lets punctuation be escaped — so a reader hands
 * the backslash back as literal text and the author sees one they never typed.
 * `1\.` is the form that survives the trip.
 */
function escapeLeading(line: string): string {
  return line.replace(LEADING_SYMBOL, '$1\\$2').replace(LEADING_NUMBER, '$1$2\\$3');
}

/**
 * A link destination in the form the parser reads back as the same URL.
 *
 * A bare destination carries no whitespace, and carries parentheses only while
 * they pair up — written bare, `https://x.com/a b` and `https://x.com/a(b` both
 * read back as literal text and the link is gone, while `https://x.com/a)b`
 * comes back truncated with its tail loose in the paragraph. `<...>` is the
 * escape hatch for all three.
 *
 * The depth ceiling mirrors the parser's: it reads two levels of nesting, so
 * anything deeper has to be wrapped for the round trip to hold.
 */
function destination(url: string): string {
  let depth = 0;
  let deepest = 0;
  let unbalanced = false;
  for (const char of url) {
    if (char === '(') deepest = Math.max(deepest, ++depth);
    else if (char === ')' && --depth < 0) unbalanced = true;
  }
  const bareSurvives = !/\s/.test(url) && !unbalanced && depth === 0 && deepest <= 2;
  // 解析器在扫描链接之前先处理反斜杠转义与代码段，所以 URL 里的字面 `\` 与
  // 反引号都必须转义：前者会被当成转义吃掉后一个字符（`a\*b` 回读成 `a*b`），
  // 后者会被配成代码段，URL 里混进 `<code>` 标记。
  const escaped = url.replace(/([\\`])/g, '\\$1');
  // `<...>` 不能包含 `>`（会被截断），但可以包含 `<`；只有出现 `>` 时才不得不
  // 裸写（DEST 字符类允许尖括号，但空白/未配对括号会丢链接）。
  return bareSurvives || url.includes('>') ? escaped : `<${escaped}>`;
}

/**
 * 链接或图片标题的转义，使解析器读回同一段文本。
 *
 * 解析器把引号之间的内容整段当作标题，所以标题自身的引号会提前闭合它，余下
 * 部分退化成游离文本；结尾的反斜杠同样会吞掉闭合引号。两者都转义才能保住
 * 整个节点。解析器的反斜杠处理在扫描标题之前就已把 `\\` 换成占位符，所以
 * 双写的反斜杠最终只还原成一个。
 */
function escapeTitle(value: string): string {
  // 反引号同样要转义：标题在扫描代码段之后才被取出，未转义的反引号会被
  // 配成代码段，标题里留下字面 `<code>`。
  return value.replace(/([\\"`])/g, '\\$1');
}

/**
 * Wrap text in one mark's delimiters.
 *
 * `code` is terminal: Markdown has no way to bold the inside of a code span, so
 * whatever else the text carries is dropped rather than emitted as literal
 * asterisks the reader would see inside the backticks.
 */
function applyMark(mark: Mark, text: string): string {
  switch (mark.type.name) {
    case 'bold':
      return `**${text}**`;
    case 'italic':
      return `*${text}*`;
    case 'strike':
      return `~~${text}~~`;
    case 'link': {
      // A link mark without an href is a link to nowhere; `[text]()` would only
      // read back as broken syntax, so the text goes out on its own.
      const href = mark.attrs.href as string | null;
      if (!href) return text;
      const title = mark.attrs.title as string | null;
      return `[${text}](${destination(href)}${title ? ` "${escapeTitle(title)}"` : ''})`;
    }
    default:
      // underline, textStyle (colour), and anything a host added: Markdown has no
      // syntax for them, so the text survives and the styling does not.
      return text;
  }
}

/**
 * 强调/删除线的定界符旁边不能是空白，否则解析器读成字面符号而不是标记。
 *
 * link 不在其列：`[ b](url)` 本来就是合法写法，空格属于链接文本；移出去只会
 * 让可点击范围缩小。
 */
const SPACE_SENSITIVE_MARKS = /*#__PURE__*/ new Set(['bold', 'italic', 'strike']);

/** 用标记包住文本，但把定界符边缘的空白留在外面（仅限必须如此的标记）。 */
function wrapKeepingSpaceOutside(mark: Mark, text: string): string {
  if (!SPACE_SENSITIVE_MARKS.has(mark.type.name)) return applyMark(mark, text);
  const leading = /^\s*/.exec(text)![0];
  const trailing = /\s*$/.exec(text)![0];
  // 调用方已滤掉纯空白文本节点，这里的 core 必非空：escapeInline 不会删掉字符，
  // 先包的 link 又一定以 `[` 开头。
  const core = text.slice(leading.length, text.length - trailing.length);
  return leading + applyMark(mark, core) + trailing;
}

/** A code span, with enough backticks to survive backticks in the content. */
function codeSpan(text: string): string {
  let fence = '`';
  while (text.includes(fence)) fence += '`';
  // 反引号贴边会粘住围栏；空白贴边则会被解析器当成分隔符剥掉。两种情况都要
  // 补一个空格——但全空白的代码段本来就不会被剥，补了反而变长。
  const edgeSpace = text.trim() !== '' && (/^\s/.test(text) || /\s$/.test(text));
  const pad = text.startsWith('`') || text.endsWith('`') || edgeSpace ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function serializeInline(node: ProseMirrorNode): string {
  let out = '';

  node.forEach((child) => {
    if (child.type.name === 'hardBreak') {
      // Two trailing spaces is the only line break GFM honours inside a paragraph.
      out += '  \n';
      return;
    }
    if (child.type.name === 'image') {
      const image = imageMarkdown(child);
      // 图片可以整体作为链接（`[![alt](src)](href)`）；其余标记 Markdown
      // 表达不了，仍按降级处理。
      const link = child.marks.find((mark) => mark.type.name === 'link');
      out += link ? applyMark(link, image) : image;
      return;
    }
    if (!child.isText) {
      out += serializeInline(child);
      return;
    }

    // A ProseMirror text node always carries text; the `??` is for the type.
    /* v8 ignore next */
    const text = child.text ?? '';
    if (child.marks.some((mark) => mark.type.name === 'code')) {
      // 代码段是终端的，但包在它外面的 mark（链接 / 强调）Markdown 表达得了。
      // 正常编辑路径被 `code.excludes = '_'` 挡住，程序化写入的文档也能往返。
      let span = codeSpan(text);
      const link = child.marks.find((mark) => mark.type.name === 'link');
      if (link) span = applyMark(link, span);
      out += child.marks
        .filter((mark) => mark.type.name !== 'code' && mark !== link)
        .reduce((acc, mark) => wrapKeepingSpaceOutside(mark, acc), span);
      return;
    }

    // 全是空白的文本节点没有标记写法；空白本身保留。
    if (!text.trim()) {
      out += escapeInline(text);
      return;
    }

    // 链接先包住整段文本，边缘空白也一并留在方括号内：`[ b](url)` 解析回来
    // 链接文本仍是 ` b`，可点击范围不会被空格挤掉。
    let inline = escapeInline(text);
    const link = child.marks.find((mark) => mark.type.name === 'link');
    if (link) inline = applyMark(link, inline);

    // 其余标记内层先包，`**[link](x)**` 才是 Markdown 读得回来的嵌套顺序。
    // 强调/删除线再把定界符边缘的空白外移；此时原有的边缘空白已经在链接内部，
    // 只有链接以外、真正贴着定界符的空白才需要移走。
    out += child.marks
      .filter((mark) => mark !== link)
      .reduce<string>((acc, mark) => wrapKeepingSpaceOutside(mark, acc), inline);
  });

  return out;
}

function imageMarkdown(node: ProseMirrorNode): string {
  // The caption is what the reader sees under the image, so it outranks `alt`
  // as the description to carry across; either may legitimately be absent.
  const src = (node.attrs.src as string | null) ?? '';
  const alt = ((node.attrs.caption ?? node.attrs.alt) as string | null) ?? '';
  const title = node.attrs.title as string | null;
  // 空 destination 后紧跟标题时，裸写 `( "t")` 会让解析器的 `\s*` 先吞掉
  // 空格，标题就变成了裸 URL。`<>` 是空目标的显式写法，解析回空串。
  const dest = destination(src) || (title ? '<>' : '');
  return `![${escapeInline(alt)}](${dest}${title ? ` "${escapeTitle(title)}"` : ''})`;
}

/**
 * Flatten a textblock onto one line.
 *
 * For the places Markdown gives a line break nowhere to land — an ATX heading, a
 * table cell. The break marker goes with the newline: leaving its two spaces
 * behind would show as a gap the author never typed, and on the next trip out
 * they would be trimmed anyway, so the source never settled.
 */
function foldBreaks(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim();
}

function prefixLines(text: string, first: string, rest = first): string {
  return text
    .split('\n')
    .map((line, index) => {
      const prefix = index === 0 ? first : rest;
      // Trailing whitespace on an otherwise blank continuation line is noise that
      // some renderers turn into a stray hard break.
      return line ? prefix + line : prefix.trimEnd();
    })
    .join('\n');
}

/**
 * Flatten a block subtree into cell text.
 *
 * 单元格里的列表 / 引用 / 分栏都是块，Markdown 的单元格放不下；但递归时必须
 * 在块与块之间留空格，否则两个列表项的 `a`、`b` 会粘成一个词 `ab`。
 */
function flattenCellBlocks(parent: ProseMirrorNode): string {
  const parts: string[] = [];
  parent.forEach((child) => {
    // 图片是块节点，可以直接坐在单元格里。交给 serializeInline 只会遍历它
    // 空的子内容，图片就地消失。
    if (child.type.name === 'image') parts.push(imageMarkdown(child));
    else if (child.isTextblock) parts.push(serializeInline(child));
    else parts.push(flattenCellBlocks(child));
  });
  return parts.filter(Boolean).join(' ');
}

/** One table row as a GFM pipe row. Cells cannot hold blocks, so they flatten. */
function tableRow(row: ProseMirrorNode): string[] {
  const cells: string[] = [];
  row.forEach((cell) => {
    cells.push(foldBreaks(flattenCellBlocks(cell).replace(/\|/g, '\\|')));
  });
  return cells;
}

function serializeTable(node: ProseMirrorNode): string {
  const rows: string[][] = [];
  node.forEach((row) => rows.push(tableRow(row)));
  // The schema puts `tableRow+` in a table, so an empty one cannot be built.
  /* v8 ignore next */
  if (!rows.length) return '';

  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row: string[]) => Array.from({ length: width }, (_unused, i) => row[i] ?? '');

  // GFM has no headerless table. A table whose first row is plain cells still
  // needs a header line, so the first row is promoted into it.
  const [header, ...body] = rows;
  const lines = [
    `| ${pad(header).join(' | ')} |`,
    `| ${Array.from({ length: width }, () => '---').join(' | ')} |`,
    ...body.map((row) => `| ${pad(row).join(' | ')} |`)
  ];
  return lines.join('\n');
}

/**
 * 嵌套列表的首项是否以空段落开头？
 *
 * 空标记无法打断段落（CommonMark），解析器会把它并进父项的惰性续行，`-` 就
 * 变成父项正文。所以这种嵌套列表必须与父项正文之间留一个空行——空行后的
 * 空标记走 afterBlank 路径，仍能开出一个新的嵌套列表项。
 */
function startsWithEmptyItem(list: ProseMirrorNode): boolean {
  const block = list.firstChild?.firstChild;
  return block?.type.name === 'paragraph' && block.content.size === 0;
}

/**
 * One list item's contents.
 *
 * Blocks are separated by a blank line as usual, except for a nested list, which
 * hangs directly off its parent's line — a blank line there makes the list
 * *loose*, and a loose item comes back as a paragraph inside the `<li>` rather
 * than as the bare text it started out as.
 */
function serializeListItem(item: ProseMirrorNode, depth: number): string {
  let out = '';
  // 空首段不能直接丢掉：它本该占住标记那一行，丢掉后紧随的块会顶到标记后面，
  // 写成 `- ---`——这本身就是一条分隔线的合法写法，再读时整个列表连同这个
  // 空项一起消失。先记下来，等第一个真正有内容的块出现时补一个换行占位。
  let emptyFirstPending = false;
  item.forEach((child) => {
    const block = serializeBlock(child, depth);
    if (block === null) {
      if (!out) emptyFirstPending = true;
      return;
    }
    const nested = child.type.name === 'bulletList' || child.type.name === 'orderedList';
    // 嵌套列表直接接在父项后面（空行会让该项变成松散项）。例外是以非 1 开头
    // 的有序列表：没有空行时，解析器会把标记当成段落正文，因为非 1 的项
    // 无法打断段落；首项为空的嵌套列表同理。
    const needsBlank =
      nested &&
      ((child.type.name === 'orderedList' && (child.attrs.start as number) !== 1) ||
        startsWithEmptyItem(child));
    if (!out) {
      // 首段为空时这个换行让 `prefixLines` 把空行写成只有标记的一行。
      out = emptyFirstPending ? `\n${block}` : block;
    } else {
      out = `${out}${nested && !needsBlank ? '\n' : '\n\n'}${block}`;
    }
  });
  return out;
}

function serializeList(node: ProseMirrorNode, ordered: boolean, depth: number): string {
  const start = (node.attrs.start as number | undefined) ?? 1;
  const items: string[] = [];
  node.forEach((item, _offset, index) => {
    const bullet = ordered ? `${start + index}. ` : '- ';
    // Continuation lines line up under the text, which is what keeps a nested
    // list attached to its parent item instead of starting a list of its own.
    items.push(prefixLines(serializeListItem(item, depth + 1), bullet, ' '.repeat(bullet.length)));
  });
  return items.join('\n');
}

/** Serialise a node's children as consecutive blocks. */
function serializeBlocks(parent: ProseMirrorNode, depth: number): string {
  const blocks: string[] = [];
  parent.forEach((child) => {
    const block = serializeBlock(child, depth);
    if (block !== null) blocks.push(block);
  });
  return blocks.join('\n\n');
}

/**
 * A textblock's inline content on its own lines.
 *
 * 宿主自定义的 textblock（`lede`、figure caption……）与段落共享这一条路径：
 * 块首的 `#`、`-`、`1.`、`>` 在 Markdown 里会被读成标题/列表/引用，段落与
 * 自定义 textblock 若不转义，源码模式一进一出就会换掉节点类型。
 */
function serializeTextblock(node: ProseMirrorNode): string | null {
  // A hard break with no text after it writes `  ` and nothing else, and a
  // blank line is precisely how Markdown ends a paragraph — read back, such a
  // line splits the paragraph in two instead of continuing it, which is the
  // blank line the author never typed. Markdown cannot hold two breaks in a
  // row, so dropping the empty one loses the smaller half: one line break
  // rather than the paragraph itself.
  const lines = serializeInline(node)
    .split('\n')
    .filter((line) => line.trim());
  // `trimEnd` is for a break that trailed the paragraph: its two spaces have
  // nothing left to break away from, and some renderers read them as one.
  const text = lines.map(escapeLeading).join('\n').trimEnd();
  // An empty paragraph carries no Markdown of its own; the blank line between
  // blocks already says everything it would have.
  return text || null;
}

function serializeBlock(node: ProseMirrorNode, depth: number): string | null {
  switch (node.type.name) {
    case 'paragraph':
      return serializeTextblock(node);

    case 'heading': {
      // The attribute has a schema default, so it is always a number here; the
      // clamp is what keeps a host's extra level from emitting `####### `.
      /* v8 ignore next */
      const level = Math.min(6, Math.max(1, (node.attrs.level as number | undefined) ?? 1));
      const hashes = '#'.repeat(level);
      // An ATX heading is one line by definition, so a hard break inside one has
      // nowhere to go. Written out, the rest of the heading lands on a line of its
      // own and reads back as a paragraph — the words survive but the heading does
      // not. Folding the break into a space keeps both.
      const text = foldBreaks(serializeInline(node));
      // 只转义井号串的最后一个：它前面的反斜杠让结束序列与空标题两条规则都
      // 不再命中，`#\#` 里的第一个井号仍是字面量。仅 `#` 的标题同样走这里，
      // 不会落进下面补井号的空标题分支。
      const safe = HEADING_TRAILING_HASH.test(text) ? `${text.slice(0, -1)}\\#` : text;
      // 空标题不能只写 `## `：结尾空格会被文档级 trim（或编辑器）丢掉，再读
      // 就成了正文段落。解析器把“只有井号”的行认作空标题，所以补一段井号。
      return safe ? `${hashes} ${safe}` : `${hashes} ${hashes}`;
    }

    case 'codeBlock': {
      const language = (node.attrs.language as string | null) ?? '';
      // Read once: `textContent` is a getter that rebuilds the string from the
      // node's children on every access, and this used it as a loop condition.
      const code = node.textContent;
      // 反引号围栏的 info 里不能出现反引号（CommonMark），否则整块退回成段落；
      // 这种语言名改用波浪号围栏。
      const fenceChar = language.includes('`') ? '~' : '`';
      // Long enough to not be closed by the same character inside the code.
      let fence = fenceChar.repeat(3);
      while (code.includes(fence)) fence += fenceChar;
      return `${fence}${language}\n${code}\n${fence}`;
    }

    case 'blockquote':
      return prefixLines(serializeBlocks(node, depth), '> ');

    case 'bulletList':
      return serializeList(node, false, depth);

    case 'orderedList':
      return serializeList(node, true, depth);

    case 'horizontalRule':
      return '---';

    case 'image': {
      // 块级图片可以整体作为链接（`[![alt](src)](href)`）。
      const image = imageMarkdown(node);
      const link = node.marks.find((mark) => mark.type.name === 'link');
      return link ? applyMark(link, image) : image;
    }

    case 'table':
      return serializeTable(node);

    // Markdown has no multi-column layout. Flattening keeps the prose, in order.
    // A column holds `block+`, so the empty arm is for the type, not for a case
    // the schema can produce.
    case 'columnBlock':
    case 'column':
      /* v8 ignore next */
      return serializeBlocks(node, depth) || null;

    // Whatever a host added. Losing the wrapper is fine; losing its words is not.
    default:
      return node.isTextblock ? serializeTextblock(node) : serializeBlocks(node, depth) || null;
  }
}

/** Serialise a whole ProseMirror document to Markdown. */
export function docToMarkdown(doc: ProseMirrorNode): string {
  // 不再对整个文档折叠换行：围栏代码块里的内容就是 Markdown 自己的文本，
  // 其中连续三个换行（比如 Python 顶层定义之间的两个空行）属于内容，
  // 而不是块与块的间距。
  return serializeBlocks(doc, 0).trim();
}
