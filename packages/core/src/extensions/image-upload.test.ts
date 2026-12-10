import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Editor } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { createUltraKit, type UltraKitOptions } from '../kit';
import type { UploadHandler } from '../upload';
import type { UploadError } from './image-upload';

/** Let the upload promise and every `.then` chained behind it settle. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createEditor(options: UltraKitOptions = {}, content = '<p>正文</p>') {
  const element = document.createElement('div');
  document.body.appendChild(element);
  return new Editor({ element, content, extensions: createUltraKit(options) });
}

function makeEditor(options: UltraKitOptions = {}, content = '<p>正文</p>') {
  const editor = createEditor(options, content);
  // Park the cursor at the end of the paragraph so an upload lands after it.
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return editor;
}

const imageFile = (name = 'a.png', type = 'image/png', bytes = 8) =>
  new File([new Uint8Array(bytes)], name, { type });

interface FakeItem {
  kind: string;
  getAsFile: () => File | null;
}

const fileItem = (file: File | null): FakeItem => ({ kind: 'file', getAsFile: () => file });

/**
 * jsdom cannot build a ClipboardEvent that carries files, and a real `paste` on
 * the editor DOM would need a working clipboard API to get that far. Hand the
 * event to the same prop prosemirror-view would call, through the same lookup.
 * `getData` is here because the paste travels through every other handler too.
 */
function clipboardEvent(items?: FakeItem[], html = ''): ClipboardEvent {
  return {
    clipboardData: items
      ? { items, getData: (type: string) => (type === 'text/html' ? html : '') }
      : undefined,
    preventDefault: vi.fn()
  } as unknown as ClipboardEvent;
}

function dropEvent(files?: File[], clientX = 40, clientY = 60): DragEvent {
  return {
    dataTransfer: files ? { files } : undefined,
    clientX,
    clientY,
    preventDefault: vi.fn()
  } as unknown as DragEvent;
}

function paste(view: EditorView, event: ClipboardEvent): boolean {
  let handled = false;
  view.someProp('handlePaste', (fn) => {
    const result = fn(view, event, Slice.empty);
    if (result) handled = true;
    return result;
  });
  return handled;
}

function drop(view: EditorView, event: DragEvent): boolean {
  let handled = false;
  view.someProp('handleDrop', (fn) => {
    const result = fn(view, event, Slice.empty, false);
    if (result) handled = true;
    return result;
  });
  return handled;
}

const placeholders = (editor: Editor) =>
  editor.view.dom.querySelectorAll('.ue-upload-placeholder').length;

let upload: Mock<UploadHandler>;
let onUploadError: Mock<(error: UploadError) => void>;

beforeEach(() => {
  document.body.innerHTML = '';
  upload = vi.fn<UploadHandler>(async () => 'https://cdn.test/a.png');
  onUploadError = vi.fn<(error: UploadError) => void>();
});

describe('ImageUpload commands', () => {
  it('sends the file to the injected handler and inserts the returned URL', async () => {
    const editor = makeEditor({ upload: { upload }, onUploadError });

    expect(editor.commands.uploadImages([imageFile()])).toBe(true);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    const [blob, filename] = upload.mock.calls[0];
    expect(blob).toBeInstanceOf(File);
    expect(filename).toBe('a.png');

    const html = editor.getHTML();
    expect(html).toContain('src="https://cdn.test/a.png"');
    expect(html).toContain('alt="a.png"');
    expect(onUploadError).not.toHaveBeenCalled();
  });

  it('rejects an unsafe URL from the handler instead of writing it into the document', async () => {
    upload = vi.fn<UploadHandler>(async () => 'javascript:alert(1)');
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(editor.getHTML()).not.toContain('<img');
    expect(editor.getHTML()).not.toContain('javascript:');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('treats an empty URL from the handler as a failure', async () => {
    // `isSafeImageUrl('')` 为真（相对 URL），不单独判空就会插出 `<img src="">`。
    upload = vi.fn<UploadHandler>(async () => '   ');
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('treats a missing URL from the handler as a failure', async () => {
    // 宿主常写 `data?.url`：字段缺失时 resolve 的是 undefined，不是 null。
    upload = vi.fn<UploadHandler>(async () => undefined as unknown as string);
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('reports a batch as failed without placeholders when the size getter throws', async () => {
    const editor = makeEditor({
      upload: {
        upload,
        maxSize: () => {
          throw new Error('not ready');
        }
      },
      onUploadError
    });
    const before = editor.getHTML();

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(editor.getHTML()).toBe(before);
    expect(placeholders(editor)).toBe(0);
    expect(upload).not.toHaveBeenCalled();
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('reports a batch as failed without placeholders when the concurrency getter throws', async () => {
    const editor = makeEditor({
      upload: {
        upload,
        concurrency: () => {
          throw new Error('not ready');
        }
      },
      onUploadError
    });
    const before = editor.getHTML();

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(editor.getHTML()).toBe(before);
    expect(placeholders(editor)).toBe(0);
    expect(upload).not.toHaveBeenCalled();
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('still reports an unsupported file when the size getter cannot be read', async () => {
    const editor = makeEditor({
      upload: {
        maxSize: () => {
          throw new Error('not ready');
        }
      },
      onUploadError
    });

    editor.commands.uploadImages([new File(['hi'], 'a.txt', { type: 'text/plain' })]);
    await flush();

    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'unsupported' }));
  });

  it('reports completed uploads as failed when the size getter breaks before flush', async () => {
    const pending = deferred<string>();
    let calls = 0;
    const editor = makeEditor({
      upload: {
        upload: () => pending.promise,
        maxSize: () => {
          // 第一次在 startUploads 里解析成功；落盘前宿主撤回了 getter。异常不能
          // 抛到 flush 链上，否则同一位置的后一批会永远等不到这一格。
          if (calls++ > 0) throw new Error('not ready');
          return 5 * 1024 * 1024;
        }
      },
      onUploadError
    });

    editor.commands.uploadImages([imageFile()]);
    await Promise.resolve();
    editor.setEditable(false);
    pending.resolve('https://cdn.test/x.png');
    await flush();

    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('re-reads the dynamic size limit for every upload', async () => {
    let maxSize = 100;
    const editor = makeEditor({
      upload: { upload, maxSize: () => maxSize },
      onUploadError
    });
    const file = () => imageFile('a.png', 'image/png', 200);

    editor.commands.uploadImages([file()]);
    await flush();

    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'too-large' }));
    expect(editor.getHTML()).not.toContain('<img');

    maxSize = 1000;
    editor.commands.uploadImages([file()]);
    await flush();

    expect(editor.getHTML()).toContain('src="https://cdn.test/a.png"');
  });

  it('keeps edits made earlier in the same chain', async () => {
    const editor = makeEditor({ upload: { upload } });

    editor.chain().insertContent('X').uploadImages([imageFile()]).run();
    await flush();

    const html = editor.getHTML();
    expect(html).toContain('X');
    expect(html).toContain('src="https://cdn.test/a.png"');
    expect(html.indexOf('X')).toBeLessThan(html.indexOf('<img'));
  });

  it('uploads at the selection a chain moved to', async () => {
    const editor = makeEditor({ upload: { upload } }, '<p>第一段</p><p>第二段</p>');

    editor.chain().setTextSelection(4).uploadImages([imageFile()]).run();
    await flush();

    const html = editor.getHTML();
    expect(html.indexOf('第一段')).toBeLessThan(html.indexOf('<img'));
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('第二段'));
  });

  it('uploads every batch when one chain calls uploadImages twice', async () => {
    const editor = makeEditor({ upload: { upload } });

    editor
      .chain()
      .uploadImages([imageFile('a.png')])
      .uploadImages([imageFile('b.png')])
      .run();
    await flush();

    // 同一条链共享一个 tr：后一次命令不能覆盖前一次的启动请求。
    expect(upload).toHaveBeenCalledTimes(2);
    const html = editor.getHTML();
    expect(html).toContain('alt="a.png"');
    expect(html).toContain('alt="b.png"');
  });

  it('只提交承载 meta 的那条事务，未 run 的链仍被丢弃', async () => {
    const editor = makeEditor({ upload: { upload } });

    // 两条链先后构建（命令都立即执行），只 run 第二条：第一条的批次不能
    // 沾第二条事务的光被消费。
    editor.chain().uploadImages([imageFile('never.png')]);
    editor
      .chain()
      .uploadImages([imageFile('live.png')])
      .run();
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(editor.getHTML()).toContain('alt="live.png"');
    expect(editor.getHTML()).not.toContain('alt="never.png"');
  });

  it('构建但从未 run 的链不会在后续事务里偷偷上传', async () => {
    const editor = makeEditor({ upload: { upload } });

    // 命令在链方法调用时就执行了；整条链没有 dispatch，批次必须作废。
    editor.chain().uploadImages([imageFile()]);
    await flush();
    expect(upload).not.toHaveBeenCalled();

    editor.commands.insertContent('X');
    await flush();
    expect(upload).not.toHaveBeenCalled();
    expect(editor.getHTML()).not.toContain('<img');
  });

  it('uploads at the selection the chain ends with', async () => {
    const editor = makeEditor({ upload: { upload } }, '<p>第一段</p><p>第二段</p>');

    // 命令在链中间调用，但上传位置应取链结束时的选区（第一段末尾）。
    editor.chain().uploadImages([imageFile()]).setTextSelection(4).run();
    await flush();

    const html = editor.getHTML();
    expect(html.indexOf('第一段')).toBeLessThan(html.indexOf('<img'));
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('第二段'));
  });

  it('refuses an empty file list', () => {
    const editor = makeEditor({ upload: { upload } });

    expect(editor.commands.uploadImages([])).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('does not upload while merely probing whether it could', async () => {
    const editor = makeEditor({ upload: { upload } });
    const before = editor.getHTML();

    // `can()` runs the command with no dispatch. Uploading there would fire a
    // real request just to answer "is this possible?".
    expect(editor.can().uploadImages([imageFile()])).toBe(true);
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(editor.getHTML()).toBe(before);
  });

  it('refuses programmatic uploads while the editor is read-only', () => {
    const editor = makeEditor({ upload: { upload } });
    editor.setEditable(false);

    expect(editor.commands.uploadImages([imageFile()])).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('文档以标题结尾时的首个 uploadImages 仍会上传', async () => {
    // StarterKit 的 TrailingNode 会在同一次 dispatch 里追加一个段落事务；
    // 队列若存在事务 meta 里，那次追加会把它清掉，上传永远不会启动。
    // 这里不能用 makeEditor：它做 setTextSelection 会先触发 TrailingNode 补段落。
    const editor = createEditor({ upload: { upload } }, '<h2>标题</h2>');

    editor.commands.uploadImages([imageFile()]);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('uploadImages 与 setEditable 同 tick 只上传一次', async () => {
    // setEditable 会在同一 tick 里多次触发 view.update；同一队列只能被消费一次。
    const editor = makeEditor({ upload: { upload } }, '<p>x</p>');

    editor.commands.uploadImages([imageFile()]);
    editor.setEditable(false);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    // 落定前编辑器已转只读：不再写文档（C3），但队列仍然只消费一次。
    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
  });
});

describe('ImageUpload paste', () => {
  it('uploads an image pasted from the clipboard', async () => {
    const editor = makeEditor({ upload: { upload } });
    const event = clipboardEvent([fileItem(imageFile('shot.png'))]);

    expect(paste(editor.view, event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1]).toBe('shot.png');
    expect(editor.getHTML()).toContain('src="https://cdn.test/a.png"');
  });

  it('replaces the selected text when an image is pasted over it', async () => {
    const editor = makeEditor({ upload: { upload } }, '<p>abcdef</p>');
    editor.commands.setTextSelection({ from: 4, to: 7 });

    paste(editor.view, clipboardEvent([fileItem(imageFile('shot.png'))]));
    await flush();

    // 与浏览器粘贴语义一致：选中的文字被图片替换。
    expect(editor.getHTML()).toContain('<img');
    expect(editor.getText()).not.toContain('def');
  });

  it('inserts a pasted image after a code block instead of splitting it', async () => {
    const editor = makeEditor({ upload: { upload } }, '<pre><code>abc</code></pre>');
    editor.commands.setTextSelection(2);

    paste(editor.view, clipboardEvent([fileItem(imageFile('shot.png'))]));
    await flush();

    const html = editor.getHTML();
    expect(html).toContain('<pre><code>abc</code></pre>');
    expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('</pre>'));
  });

  it('leaves a clipboard that also carries HTML to the default paste', async () => {
    const editor = makeEditor({ upload: { upload } });
    const before = editor.getHTML();
    // 从 Word / 网页复制「段落 + 图片」：只取图片会把文字静默丢掉。
    const event = clipboardEvent([fileItem(imageFile('shot.png'))], '<p>附带文字</p>');

    expect(paste(editor.view, event)).toBe(false);
    await flush();

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(editor.getHTML()).toBe(before);
  });

  it('leaves a nameless clipboard image without an alt', async () => {
    const editor = makeEditor({ upload: { upload } });

    paste(editor.view, clipboardEvent([fileItem(imageFile(''))]));
    await flush();

    const html = editor.getHTML();
    expect(html).toContain('src="https://cdn.test/a.png"');
    expect(html).not.toContain('alt=');
  });

  it('ignores a pasted text file so the default paste still runs', async () => {
    const editor = makeEditor({ upload: { upload }, onUploadError });
    const before = editor.getHTML();
    const text = new File(['hi'], 'a.txt', { type: 'text/plain' });

    const event = clipboardEvent([fileItem(text)]);
    expect(paste(editor.view, event)).toBe(false);
    await flush();

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(onUploadError).not.toHaveBeenCalled();
    expect(editor.getHTML()).toBe(before);
  });

  it('ignores clipboard entries that are not files', () => {
    const editor = makeEditor({ upload: { upload } });

    expect(paste(editor.view, clipboardEvent([{ kind: 'string', getAsFile: () => null }]))).toBe(
      false
    );
    // A file entry the browser refuses to hand over is not a file either.
    expect(paste(editor.view, clipboardEvent([fileItem(null)]))).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('ignores a paste that carries no clipboard data at all', () => {
    const editor = makeEditor({ upload: { upload } });

    expect(paste(editor.view, clipboardEvent())).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('leaves image paste to the host while the editor is read-only', () => {
    const editor = makeEditor({ upload: { upload } });
    editor.setEditable(false);
    const event = clipboardEvent([fileItem(imageFile())]);

    expect(paste(editor.view, event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('ImageUpload drop', () => {
  it('uploads an image dropped at the position under the pointer', async () => {
    const editor = makeEditor({ upload: { upload } }, '<p>第一段</p><p>第二段</p>');
    // jsdom does no layout, so posAtCoords can never resolve a real point.
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0, affinity: 0 });

    const event = dropEvent([imageFile('dropped.png')]);
    expect(drop(editor.view, event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await flush();

    expect(upload).toHaveBeenCalledTimes(1);
    expect(editor.view.posAtCoords).toHaveBeenCalledWith({ left: 40, top: 60 });

    // Dropped on the first paragraph, not at the selection, which sits in the second.
    const html = editor.getHTML();
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf('第一段'));
  });

  it('falls back to the selection when the drop point resolves to nothing', async () => {
    const editor = makeEditor({ upload: { upload } });
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null);

    expect(drop(editor.view, dropEvent([imageFile()]))).toBe(true);
    await flush();

    // Selection sits at the end of the paragraph, so the image follows it.
    expect(editor.getHTML()).toBe(
      '<p>正文</p><img src="https://cdn.test/a.png" alt="a.png"><p></p>'
    );
  });

  it('inserts a dropped image after a code block instead of splitting it', async () => {
    const editor = makeEditor({ upload: { upload } }, '<pre><code>abc</code></pre>');
    editor.commands.setTextSelection(2);
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null);

    expect(drop(editor.view, dropEvent([imageFile()]))).toBe(true);
    await flush();

    const html = editor.getHTML();
    expect(html).toContain('<pre><code>abc</code></pre>');
    expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('</pre>'));
  });

  it('ignores a dropped text file and a drop with no files', () => {
    const editor = makeEditor({ upload: { upload } });
    const text = new File(['hi'], 'a.txt', { type: 'text/plain' });

    expect(drop(editor.view, dropEvent([text]))).toBe(false);
    expect(drop(editor.view, dropEvent())).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it('ignores image drops while the editor is read-only', () => {
    const editor = makeEditor({ upload: { upload } });
    editor.setEditable(false);
    const event = dropEvent([imageFile()]);

    expect(drop(editor.view, event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('ImageUpload rejection', () => {
  it('rejects a file whose type is not accepted, without touching the document', async () => {
    const editor = makeEditor({ upload: { upload }, onUploadError });
    const before = editor.getHTML();

    editor.commands.uploadImages([new File(['hi'], 'a.txt', { type: 'text/plain' })]);
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(onUploadError).toHaveBeenCalledTimes(1);
    const error = onUploadError.mock.calls[0][0];
    expect(error.code).toBe('unsupported');
    expect(error.file).toBeInstanceOf(File);
    expect(error.max).toBe('5.00MB');
    expect(editor.getHTML()).toBe(before);
    expect(placeholders(editor)).toBe(0);
  });

  it('rejects a file over the size limit and reports both sizes in human units', async () => {
    const editor = makeEditor({
      upload: { upload, maxSize: 1024 * 1024 },
      onUploadError
    });
    const before = editor.getHTML();

    editor.commands.uploadImages([imageFile('big.png', 'image/png', 2 * 1024 * 1024)]);
    await flush();

    expect(upload).not.toHaveBeenCalled();
    const error = onUploadError.mock.calls[0][0];
    expect(error.code).toBe('too-large');
    expect(error.size).toBe('2.00MB');
    expect(error.max).toBe('1.00MB');
    expect(editor.getHTML()).toBe(before);
    expect(placeholders(editor)).toBe(0);
  });

  // onError 是宿主代码：它抛错不能让筛选短路，否则同批里合法的那张也不会
  // 上传，占位符和文档就此停在半路。
  it('滤镜回调抛错后仍上传同批的其余文件', async () => {
    const throwingOnError = vi.fn(() => {
      throw new Error('host error');
    });
    const editor = makeEditor({ upload: { upload }, onUploadError: throwingOnError });

    editor.commands.uploadImages([
      new File(['hi'], 'a.txt', { type: 'text/plain' }),
      imageFile('ok.png')
    ]);
    await flush();

    expect(throwingOnError).toHaveBeenCalledWith(expect.objectContaining({ code: 'unsupported' }));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(editor.getHTML()).toContain('src="https://cdn.test/a.png"');
    expect(placeholders(editor)).toBe(0);
  });

  it('respects a narrowed accept list', async () => {
    const editor = makeEditor({
      upload: { upload, accept: ['image/png'] },
      onUploadError
    });

    paste(editor.view, clipboardEvent([fileItem(imageFile('anim.gif', 'image/gif'))]));
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(onUploadError.mock.calls[0][0].code).toBe('unsupported');
  });

  it('stays quiet when the host supplied no error handler', async () => {
    const editor = makeEditor({ upload: { upload, maxSize: 4 } });
    const before = editor.getHTML();

    expect(() => editor.commands.uploadImages([imageFile()])).not.toThrow();
    await flush();

    expect(upload).not.toHaveBeenCalled();
    expect(editor.getHTML()).toBe(before);
  });
});

describe('ImageUpload placeholder', () => {
  it('shows a placeholder while the upload is in flight and swaps it for the image', async () => {
    const pending = deferred<string>();
    const editor = makeEditor({ upload: { upload: () => pending.promise } });

    editor.commands.uploadImages([imageFile()]);
    // 插件会在 dispatch 落定后从微任务里启动上传。
    await Promise.resolve();
    expect(placeholders(editor)).toBe(1);
    // The placeholder is a decoration, so it never reaches the serialised HTML.
    expect(editor.getHTML()).toBe('<p>正文</p>');

    pending.resolve('https://cdn.test/done.png');
    await flush();

    expect(placeholders(editor)).toBe(0);
    expect(editor.getHTML()).toContain('src="https://cdn.test/done.png"');
  });

  it('keeps two in-flight uploads on their own placeholders, whatever order they land in', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload } }, '<p>第一段</p><p>第二段</p>');

    editor.commands.setTextSelection(4);
    editor.commands.uploadImages([imageFile('a.png')]);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(2);

    // The second upload finishes first: it must not consume the first one's spot.
    second.resolve('https://cdn.test/second.png');
    await flush();
    expect(placeholders(editor)).toBe(1);

    first.resolve('https://cdn.test/first.png');
    await flush();

    const html = editor.getHTML();
    expect(placeholders(editor)).toBe(0);
    expect(html.indexOf('https://cdn.test/first.png')).toBeLessThan(
      html.indexOf('https://cdn.test/second.png')
    );
  });

  it('keeps file order even when a later file finishes first', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload } });

    editor.commands.uploadImages([imageFile('first.png'), imageFile('second.png')]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(2);

    // 第二个结果被缓冲在第一个后面：此时还没有插入任何图片。
    second.resolve('https://cdn.test/second.png');
    await flush();
    expect(placeholders(editor)).toBe(2);
    expect(editor.getHTML()).not.toContain('https://cdn.test/second.png');
    expect(editor.getHTML()).not.toContain('https://cdn.test/first.png');

    first.resolve('https://cdn.test/first.png');
    await flush();

    const html = editor.getHTML();
    expect(placeholders(editor)).toBe(0);
    expect(html).toContain('alt="first.png"');
    expect(html).toContain('alt="second.png"');
    expect(html.indexOf('https://cdn.test/first.png')).toBeLessThan(
      html.indexOf('https://cdn.test/second.png')
    );
  });

  it('limits the number of uploads running at once', async () => {
    const pending: Array<ReturnType<typeof deferred<string>>> = [];
    let active = 0;
    let peak = 0;
    upload = vi.fn<UploadHandler>(() => {
      const gate = deferred<string>();
      pending.push(gate);
      active++;
      peak = Math.max(peak, active);
      return gate.promise.finally(() => active--);
    });
    const editor = makeEditor({ upload: { upload, concurrency: 2 } });

    editor.commands.uploadImages([
      imageFile('a.png'),
      imageFile('b.png'),
      imageFile('c.png'),
      imageFile('d.png')
    ]);
    await Promise.resolve();

    expect(placeholders(editor)).toBe(4);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(peak).toBe(2);

    pending[1].resolve('https://cdn.test/b.png');
    await flush();
    // 整批落定前结果都会缓冲；空出来的 worker 仍会启动 c。
    expect(upload).toHaveBeenCalledTimes(3);
    expect(editor.getHTML()).not.toContain('https://cdn.test/b.png');
    expect(placeholders(editor)).toBe(4);
    expect(peak).toBe(2);

    pending[0].resolve('https://cdn.test/a.png');
    await flush();
    expect(upload).toHaveBeenCalledTimes(4);
    expect(editor.getHTML()).not.toContain('<img');

    pending.slice(2).forEach((gate, index) => gate.resolve(`https://cdn.test/${index}.png`));
    await flush();
    expect(placeholders(editor)).toBe(0);
    const html = editor.getHTML();
    expect(html.indexOf('https://cdn.test/a.png')).toBeLessThan(
      html.indexOf('https://cdn.test/b.png')
    );
  });

  it('leaves no debris behind when the upload fails', async () => {
    const pending = deferred<string>();
    const editor = makeEditor({ upload: { upload: () => pending.promise }, onUploadError });
    const before = editor.getHTML();

    editor.commands.uploadImages([imageFile()]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(1);

    pending.reject(new Error('507'));
    await flush();

    expect(placeholders(editor)).toBe(0);
    expect(editor.getHTML()).toBe(before);
    expect(editor.getHTML()).not.toContain('<img');
    const error = onUploadError.mock.calls[0][0];
    expect(error.code).toBe('failed');
    expect(error.size).toBe('0.00MB');
  });

  it('drops the result when the placeholder is gone by the time it lands', async () => {
    const pending = deferred<string>();
    const editor = makeEditor({ upload: { upload: () => pending.promise } });

    editor.commands.uploadImages([imageFile()]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(1);

    // The user rewrote the block while the upload was in flight — there is no
    // longer a spot to parachute the image into.
    editor.commands.setContent('<p>换了内容</p>');
    expect(placeholders(editor)).toBe(0);

    pending.resolve('https://cdn.test/late.png');
    await flush();

    expect(editor.getHTML()).toBe('<p>换了内容</p>');
  });

  it('uploadImages 后同 tick clearContent 不抛 RangeError，也不静默丢图', async () => {
    const editor = createEditor({ upload: { upload }, onUploadError }, '<p>很长的正文</p>');

    editor.commands.setTextSelection(5);
    editor.commands.uploadImages([imageFile()]);
    editor.commands.clearContent();
    await flush();

    // 内容已被清空，原位不再有意义：不往空文档里硬塞图片，且必须上报失败，
    // 而不是让 Promise 无声 reject（NEW-10）。
    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalled();
  });

  // 位置不可放置时逐张上报失败。宿主回调抛错不能让遍历中断：其余文件再也
  // 收不到通知，微任务路径还会把异常变成未捕获异常。
  it('位置不可放置时 onError 抛错仍逐张上报', async () => {
    const throwingOnError = vi.fn(() => {
      throw new Error('host error');
    });
    const editor = createEditor(
      { upload: { upload }, onUploadError: throwingOnError },
      '<p>很长的正文</p>'
    );

    editor.commands.setTextSelection(5);
    editor.commands.uploadImages([imageFile('a.png'), imageFile('b.png')]);
    editor.commands.clearContent();
    await flush();

    expect(throwingOnError).toHaveBeenCalledTimes(2);
    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
  });

  it('同位置两批上传按发起顺序落盘，即使后发起的先完成', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload } });

    editor.commands.uploadImages([imageFile('a.png')]);
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(2);

    // B 先完成：不能抢在 A 前面落盘（IMG-2）。
    second.resolve('https://cdn.test/second.png');
    await flush();
    expect(editor.getHTML()).not.toContain('https://cdn.test/second.png');

    first.resolve('https://cdn.test/first.png');
    await flush();

    const html = editor.getHTML();
    expect(placeholders(editor)).toBe(0);
    expect(html.indexOf('https://cdn.test/first.png')).toBeLessThan(
      html.indexOf('https://cdn.test/second.png')
    );
  });

  it('上传在途切只读后不写文档，并上报失败', async () => {
    const pending = deferred<string>();
    const editor = makeEditor({ upload: { upload: () => pending.promise }, onUploadError });
    const before = editor.getHTML();

    editor.commands.uploadImages([imageFile()]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(1);

    // 上传还没落地时用户把编辑器切成只读；完成后不能再改只读文档。
    editor.setEditable(false);
    pending.resolve('https://cdn.test/x.png');
    await flush();

    expect(editor.getHTML()).toBe(before);
    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('只读批次失败后释放链，恢复可编辑时同位置后一批仍能落盘', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile('a.png')]);
    await Promise.resolve();
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();

    editor.setEditable(false);
    first.resolve('https://cdn.test/first.png');
    await flush();
    // A 在只读状态下失败，但必须放行链上的那一格。
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));

    editor.setEditable(true);
    second.resolve('https://cdn.test/second.png');
    await flush();

    expect(editor.getHTML()).toContain('https://cdn.test/second.png');
    expect(placeholders(editor)).toBe(0);
  });

  it('占位符被 AI 生成替换后上报失败而不是静默丢图', async () => {
    const pending = deferred<string>();
    const editor = makeEditor(
      { upload: { upload: () => pending.promise }, onUploadError },
      '<p></p>'
    );

    editor.commands.uploadImages([imageFile()]);
    await Promise.resolve();
    expect(placeholders(editor)).toBe(1);

    // AI 流式生成把空块整块替换掉，落在这个块里的占位符 decoration 随之消失。
    editor.commands.aiStreamStart();
    editor.commands.aiStreamSet('生成的内容');
    expect(placeholders(editor)).toBe(0);

    pending.resolve('https://cdn.test/x.png');
    await flush();

    expect(editor.getHTML()).not.toContain('<img');
    expect(placeholders(editor)).toBe(0);
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
  });

  it('失败批次会释放链，不阻塞同位置的后一批', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile('a.png')]);
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();

    second.resolve('https://cdn.test/second.png');
    await flush();
    // A 还没落定，B 只能排队。
    expect(editor.getHTML()).not.toContain('https://cdn.test/second.png');

    first.reject(new Error('boom'));
    await flush();

    // A 失败也要放行链，否则 B 会永远卡在等 A 的那一格上。
    expect(onUploadError).toHaveBeenCalledWith(expect.objectContaining({ code: 'failed' }));
    expect(editor.getHTML()).toContain('https://cdn.test/second.png');
    expect(placeholders(editor)).toBe(0);
  });

  it('占位符跨 tick 漂移后，两批仍按发起顺序落盘', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const editor = makeEditor({ upload: { upload } }, '<p>ab</p>');

    // A 在位置 2 发起并落下占位符。
    editor.commands.setTextSelection(2);
    editor.commands.uploadImages([imageFile('a.png')]);
    await Promise.resolve();

    // 在 A 前面插入字符，占位符漂到 3；B 在新位置 3 发起。
    editor.commands.insertContentAt(1, 'x');
    editor.commands.setTextSelection(3);
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();

    // B 先完成：不同 tick 也必须等 A 先落盘（槽键要跟着占位符漂移）。
    second.resolve('https://cdn.test/second.png');
    await flush();
    expect(editor.getHTML()).not.toContain('https://cdn.test/second.png');

    first.resolve('https://cdn.test/first.png');
    await flush();

    const html = editor.getHTML();
    expect(placeholders(editor)).toBe(0);
    expect(html.indexOf('https://cdn.test/first.png')).toBeLessThan(
      html.indexOf('https://cdn.test/second.png')
    );
  });

  it('onError 抛错后同位置下一批仍能 flush', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const throwingOnError = vi.fn(() => {
      throw new Error('host error');
    });
    const editor = makeEditor({ upload: { upload }, onUploadError: throwingOnError });

    editor.commands.uploadImages([imageFile('a.png')]);
    editor.commands.uploadImages([imageFile('b.png')]);
    await Promise.resolve();

    second.resolve('https://cdn.test/second.png');
    await flush();
    first.reject(new Error('boom'));
    await flush();

    // 宿主回调抛错不能把这一格永远锁住。
    expect(throwingOnError).toHaveBeenCalled();
    expect(editor.getHTML()).toContain('https://cdn.test/second.png');
    expect(placeholders(editor)).toBe(0);
  });

  it('never starts uploads when torn down before the microtask runs', async () => {
    const editor = makeEditor({ upload: { upload } });

    editor.commands.uploadImages([imageFile()]);
    editor.destroy();

    // 插件从微任务里排队启动上传；到那时视图已经销毁。
    await Promise.resolve();
    expect(upload).not.toHaveBeenCalled();
  });

  it('abandons an upload that lands after the editor is torn down', async () => {
    const succeed = deferred<string>();
    const fail = deferred<string>();
    upload = vi
      .fn<UploadHandler>()
      .mockReturnValueOnce(succeed.promise)
      .mockReturnValueOnce(fail.promise);
    const editor = makeEditor({ upload: { upload }, onUploadError });

    editor.commands.uploadImages([imageFile('a.png'), imageFile('b.png')]);
    // 先让上传启动，teardown 之前这些 promise 才挂上处理器。
    await Promise.resolve();
    editor.destroy();

    succeed.resolve('https://cdn.test/late.png');
    fail.reject(new Error('gone'));
    await expect(flush()).resolves.toBeUndefined();

    // Dispatching into a destroyed view throws; both outcomes must stay quiet.
    expect(onUploadError).not.toHaveBeenCalled();
  });
});
