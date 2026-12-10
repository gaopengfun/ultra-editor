import { beforeEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { ReplaceStep } from '@tiptap/pm/transform';
import { createUltraKit } from '../kit';
import { aiStreamRange, isAIStreaming, isAIStreamTransaction } from './ai-stream';

function makeEditor(content: string) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  return new Editor({ element, content, extensions: createUltraKit() });
}

let editor: Editor;

beforeEach(() => {
  document.body.innerHTML = '';
  editor = makeEditor('<h2>标题</h2><p>正文一</p>');
});

describe('AIStream', () => {
  it('writes after the current block instead of splitting it', () => {
    // Cursor in the middle of the heading — the naive implementation tore the
    // heading in half and stranded an empty one behind.
    editor.commands.setTextSelection(3);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('生成的内容');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toBe('<h2>标题</h2><p>生成的内容</p><p>正文一</p>');
    expect(html).not.toContain('<h2></h2>');
  });

  it('replaces an empty block rather than writing around it', () => {
    editor.commands.setContent('<p>正文</p><p></p>');
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('AI 段落');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toBe('<p>正文</p><p>AI 段落</p>');
  });

  it('turns blank-line-separated output into separate paragraphs', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段</p>');
  });

  it('CRLF 分段且不写入字面 \\r', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    // Windows 网关常把 `\n` 换成 `\r\n`；未归一化时 `\r\n\r\n` 匹配不上段落
    // 分隔，字面 `\r` 还会被当成普通字符写进文档。
    editor.commands.aiStreamSet('第一段\r\n\r\n第二段');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段</p>');
    expect(html).not.toContain('\r');
  });

  it('CRLF 分段在增量 chunk 中仍然分成两段', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    // 段落分隔由后一个 chunk 带来：增量路径必须按归一化后的 `\n\n` 判定，
    // 否则 CRLF 会被当成行内文本，两段被并成一段。
    editor.commands.aiStreamSet('第一段\r\n\r\n第二段');
    editor.commands.aiStreamSet('第一段\r\n\r\n第二段继续');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段继续</p>');
    expect(html).not.toContain('\r');
  });

  it('CRLF 的空行分处两个 chunk 时同样分段', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段\r\n');
    editor.commands.aiStreamSet('第一段\r\n\r\n第二段');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段</p>');
    expect(html).not.toContain('\r');
  });

  it('keeps a single newline as a line break inside one paragraph', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    // A chunk that lands mid-line is the normal case: the trailing newline must
    // not become a literal character, nor an empty text node.
    editor.commands.aiStreamSet('第一行\n');
    editor.commands.aiStreamSet('第一行\n第二行');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toContain('<p>第一行<br>第二行</p>');
  });

  it('opens a new paragraph when the blank-line boundary arrives in a later chunk', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.aiStreamSet('第一段\n\n第二段继续');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段继续</p>');
  });

  it('appends within the trailing paragraph instead of re-rendering the region', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();

    const replaced: Array<{ from: number; to: number }> = [];
    editor.on('transaction', ({ transaction }) => {
      if (!isAIStreamTransaction(transaction)) return;
      for (const step of transaction.steps) {
        if (step instanceof ReplaceStep) replaced.push({ from: step.from, to: step.to });
      }
    });

    editor.commands.aiStreamSet('第一段');
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.aiStreamSet('第一段\n\n第二段继续');

    const last = replaced[replaced.length - 1];
    // 第三次写入只往最后一段里插内容，不再整段重建；全量实现会替换整个区间。
    expect(last.to - last.from).toBe(0);
    expect(editor.getHTML()).toContain('<p>第二段继续</p>');
  });

  it('turns a blank line split across chunks into a paragraph break', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    // 前一个 chunk 以单个 `\n` 结尾，后一个以 `\n` 开头：拼起来才是段落分隔。
    editor.commands.aiStreamSet('第一段\n');
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段</p>');
  });

  it('is a no-op when the same accumulated text arrives twice', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    editor.commands.aiStreamSet('第一段');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toContain('<p>第一段</p>');
  });

  it('re-renders only from the last paragraph when a new break arrives', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.aiStreamSet('第一段\n\n第二段\n\n第三段');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('<p>第一段</p>');
    expect(html).toContain('<p>第二段</p>');
    expect(html).toContain('<p>第三段</p>');
  });

  it('keeps appending correctly after a foreign edit shifts the region', () => {
    editor.commands.setContent('<p>宿主正文</p>');
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段\n\n第二段');
    editor.commands.insertContentAt(1, '插');
    editor.commands.aiStreamSet('第一段\n\n第二段继续');
    editor.commands.aiStreamAccept();

    const html = editor.getHTML();
    expect(html).toContain('插宿主正文');
    expect(html).toContain('<p>第二段继续</p>');
  });

  it('renders a first chunk that follows an empty one', () => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('');
    editor.commands.aiStreamSet('第一段');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toContain('<p>第一段</p>');
  });

  it('renders an empty chunk as nothing at all', () => {
    const before = editor.getHTML();
    editor.commands.setTextSelection(3);
    editor.commands.aiStreamStart();

    // The first chunk off the wire is routinely empty.
    expect(editor.commands.aiStreamSet('')).toBe(true);
    expect(editor.getHTML()).toBe(before);
  });

  it('accepts a generation that produced nothing without touching the document', () => {
    const before = editor.getHTML();

    editor.commands.setTextSelection(3);
    editor.commands.aiStreamStart();
    expect(editor.commands.aiStreamAccept()).toBe(true);

    expect(editor.getHTML()).toBe(before);
    expect(aiStreamRange(editor.state)).toBeNull();
  });

  it('answers a can() probe without writing anything', () => {
    const before = editor.getHTML();

    // A `can()` probe runs the command with no dispatch: every one of them has to
    // answer without touching the document.
    expect(editor.can().aiStreamStart()).toBe(true);
    expect(aiStreamRange(editor.state)).toBeNull();

    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('生成的内容');

    expect(editor.can().aiStreamSet('别的内容')).toBe(true);
    expect(editor.can().aiStreamAccept()).toBe(true);
    expect(editor.can().aiStreamDiscard()).toBe(true);
    expect(editor.getHTML()).toContain('生成的内容');
    expect(aiStreamRange(editor.state)).not.toBeNull();

    editor.commands.aiStreamDiscard();
    expect(editor.getHTML()).toBe(before);
  });

  it('leaves no trace when the generation is discarded', () => {
    const before = editor.getHTML();

    editor.commands.setTextSelection(3);
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('一些');
    editor.commands.aiStreamSet('一些流式内容');
    editor.commands.aiStreamDiscard();

    expect(editor.getHTML()).toBe(before);
    expect(aiStreamRange(editor.state)).toBeNull();
  });

  it('collapses an accepted generation into a single undo step', () => {
    const before = editor.getHTML();

    editor.commands.setTextSelection(3);
    editor.commands.aiStreamStart();
    // Every streamed chunk is its own transaction; none of them may reach history.
    for (const text of ['生', '生成', '生成的', '生成的内容']) {
      editor.commands.aiStreamSet(text);
    }
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toContain('生成的内容');

    editor.commands.undo();
    expect(editor.getHTML()).toBe(before);
  });

  it('marks provisional transactions but leaves the accepted edit ordinary', () => {
    const provisional: boolean[] = [];
    editor.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) provisional.push(isAIStreamTransaction(transaction));
    });

    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('生成的内容');
    editor.commands.aiStreamAccept();

    expect(provisional).toEqual([true, true, false]);
  });

  it('refuses to start a second generation while one is running', () => {
    editor.commands.aiStreamStart();
    expect(editor.commands.aiStreamStart()).toBe(false);
  });

  it('reports whether a generation is in flight', () => {
    expect(isAIStreaming(editor.state)).toBe(false);

    editor.commands.aiStreamStart();
    expect(isAIStreaming(editor.state)).toBe(true);

    editor.commands.aiStreamDiscard();
    expect(isAIStreaming(editor.state)).toBe(false);
  });

  it('整文档替换后丢弃区间，后续 chunk 不再覆盖宿主内容', () => {
    editor.commands.setContent('<p>宿主正文</p>');
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    editor.commands.setContent('<p>宿主新文档</p>');
    expect(editor.commands.aiStreamSet('第二段')).toBe(false);
    expect(editor.getHTML()).toBe('<p>宿主新文档</p>');
    expect(editor.commands.aiStreamDiscard()).toBe(false);
    expect(editor.getHTML()).toBe('<p>宿主新文档</p>');
  });

  it('局部编辑不会误伤流式区间', () => {
    editor.commands.setContent('<p>宿主正文</p>');
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    // 只动文档开头的一个字符：ReplaceStep 的 from 不是 0，区间要照常保留。
    editor.commands.insertContentAt(1, '插');

    expect(isAIStreaming(editor.state)).toBe(true);
    expect(editor.commands.aiStreamSet('第二段')).toBe(true);
  });

  it('只改标记的事务不会误伤流式区间', () => {
    editor.commands.setContent('<p>宿主正文</p>');
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('第一段');
    // 加粗产生的是 AddMarkStep，不是 ReplaceStep，同样不能让区间失效。
    editor.commands.setTextSelection({ from: 1, to: 3 });
    editor.commands.toggleBold();

    expect(isAIStreaming(editor.state)).toBe(true);
  });

  it('refuses to set, accept or discard when nothing is streaming', () => {
    expect(editor.commands.aiStreamSet('文本')).toBe(false);
    expect(editor.commands.aiStreamAccept()).toBe(false);
    expect(editor.commands.aiStreamDiscard()).toBe(false);
  });

  it('writes at the block boundary when the selection is a node, not a cursor', () => {
    editor.commands.setContent('<p>正文</p><hr><p>结尾</p>');
    // A horizontal rule has no textblock to write into: the region has to open at
    // the document level rather than hunt for a block that isn't there.
    editor.commands.setNodeSelection(4);

    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('AI 段落');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toBe('<p>正文</p><hr><p>AI 段落</p><p>结尾</p>');
  });

  it('writes inside the quote when a quoted paragraph is selected as a node', () => {
    editor.commands.setContent('<blockquote><p>引用</p></blockquote>');
    // The selection's end resolves inside the blockquote, which is not a textblock —
    // the target has to climb out of it rather than write into the wrapper itself.
    editor.commands.setNodeSelection(1);

    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('AI 段落');
    editor.commands.aiStreamAccept();

    expect(editor.getHTML()).toContain('<blockquote><p>引用</p><p>AI 段落</p></blockquote>');
  });

  // The `/write` shape: the slash text is deleted first, so the generation starts
  // from an empty paragraph, which the streaming region replaces outright.
  //
  // These build their own editor rather than calling setContent — setContent is
  // itself an undoable step, and ProseMirror's history would group it with the
  // accept that follows milliseconds later, making one undo look like two.
  describe('generating from an empty block', () => {
    let blank: Editor;

    beforeEach(() => {
      blank = makeEditor('<p>正文</p><p></p>');
      blank.commands.setTextSelection(blank.state.doc.content.size - 1);
    });

    it('gives the empty paragraph back on undo, not just the generated text', () => {
      const before = blank.getHTML();

      blank.commands.aiStreamStart();
      blank.commands.aiStreamSet('AI 段落');
      blank.commands.aiStreamAccept();
      expect(blank.getHTML()).toBe('<p>正文</p><p>AI 段落</p>');

      blank.commands.undo();
      expect(blank.getHTML()).toBe(before);
    });

    it('gives the empty paragraph back on discard', () => {
      const before = blank.getHTML();

      blank.commands.aiStreamStart();
      blank.commands.aiStreamSet('AI 段落');
      blank.commands.aiStreamDiscard();

      expect(blank.getHTML()).toBe(before);
    });

    // Regression: a click before the user decides is a selection-only
    // transaction that runs through the region's position-mapping branch. That
    // branch used to rebuild the range without `consumedEmptyBlock`, so the
    // swallowed paragraph was forgotten and discard/undo lost it.
    it('restores the empty paragraph on discard after a click moves the selection', () => {
      const before = blank.getHTML();

      blank.commands.aiStreamStart();
      blank.commands.aiStreamSet('AI 段落');
      blank.commands.setTextSelection(1);
      blank.commands.aiStreamDiscard();

      expect(blank.getHTML()).toBe(before);
    });

    it('gives the empty paragraph back on undo after a click moves the selection', () => {
      const before = blank.getHTML();

      blank.commands.aiStreamStart();
      blank.commands.aiStreamSet('AI 段落');
      blank.commands.setTextSelection(1);
      blank.commands.aiStreamAccept();
      expect(blank.getHTML()).toBe('<p>正文</p><p>AI 段落</p>');

      blank.commands.undo();
      expect(blank.getHTML()).toBe(before);
    });
  });

  it('leaves no trailing paragraph behind after discarding in a trailing empty block', () => {
    // 文档以空代码块结尾时，TrailingNode 会在任何文档变化后补一个段落；
    // 流式渲染与丢弃都不是作者编辑，补出来的段落会破坏「丢弃不留痕迹」。
    const trailing = makeEditor('<p>正文</p><pre><code></code></pre>');
    trailing.commands.setTextSelection(trailing.state.doc.content.size - 1);
    // 选区事务本身也会触发 TrailingNode 补段落；基线要在它之后再取。
    const before = trailing.getHTML();

    trailing.commands.aiStreamStart();
    trailing.commands.aiStreamSet('AI 代码');
    trailing.commands.aiStreamDiscard();

    expect(trailing.getHTML()).toBe(before);
    trailing.destroy();
  });
});

// 空块不只有段落：`/write` 在空标题、空代码块里同样会吞掉块本身。撤销时
// 必须按原类型重建，否则作者得到的是一个空段落，结构被悄悄改掉。
// 空块放在文档开头：放在结尾会触发 TrailingNode 自动补段落，掩盖被测行为。
describe('generating from an empty non-paragraph block', () => {
  it('gives the empty heading back on discard instead of a paragraph', () => {
    const heading = makeEditor('<h2></h2><p>正文</p>');
    const before = heading.getHTML();
    heading.commands.setTextSelection(1);

    heading.commands.aiStreamStart();
    heading.commands.aiStreamSet('AI 内容');
    heading.commands.aiStreamDiscard();

    expect(heading.getHTML()).toBe(before);
  });

  it('gives the empty heading back on undo after accepting', () => {
    const heading = makeEditor('<h2></h2><p>正文</p>');
    const before = heading.getHTML();
    heading.commands.setTextSelection(1);

    heading.commands.aiStreamStart();
    heading.commands.aiStreamSet('AI 内容');
    heading.commands.aiStreamAccept();
    // 生成结果本身按段落写入。
    expect(heading.getHTML()).toBe('<p>AI 内容</p><p>正文</p>');

    heading.commands.undo();
    expect(heading.getHTML()).toBe(before);
  });

  it('gives an empty code block back on discard', () => {
    const code = makeEditor('<pre><code></code></pre><p>正文</p>');
    const before = code.getHTML();
    // 空 codeBlock 位于 0..2，光标在块内只有位置 1。
    code.commands.setTextSelection(1);

    code.commands.aiStreamStart();
    code.commands.aiStreamSet('AI 内容');
    code.commands.aiStreamDiscard();

    expect(code.getHTML()).toBe(before);
  });
});
