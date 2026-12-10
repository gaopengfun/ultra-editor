import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { resolveToggle, type Toggle } from '../ai/types';
import { looksLikeMarkdown, markdownToHTML } from '../markdown';

/** 与 `UltraKitOptions.features` 同步：schema 里没有的节点，转换只会静默丢内容。 */
export interface MarkdownPasteFeatures {
  image?: boolean;
  table?: boolean;
  codeBlock?: boolean;
}

export interface MarkdownPasteOptions {
  /** Runtime toggle; the plugin stays mounted so a host can switch it back on. */
  enabled: Toggle;
  /** 缺失（或为 true）的开关按「可表示」处理。 */
  features: MarkdownPasteFeatures;
}

/**
 * 转换结果会含 schema 不支持的节点时，宁可不接管。
 *
 * 原样落地只是「没变富文本」，插图/表格被 ProseMirror 静默丢弃却是真的丢内容。
 *
 * 判断必须基于**解析结果**而不是源文本的启发式正则：`| --- |` 可以是省略外侧
 * 竖线的表格，围栏可以嵌在引用里，行首锚定的正则都看不见，转换后 schema 又
 * 接不住。
 */
function canRepresent(html: string, features: MarkdownPasteFeatures): boolean {
  return !(
    (features.image === false && /<img[\s>]/.test(html)) ||
    (features.table === false && /<table[\s>]/.test(html)) ||
    (features.codeBlock === false && /<pre[\s>]/.test(html))
  );
}

export const markdownPasteKey = /*#__PURE__*/ new PluginKey('ueMarkdownPaste');

/**
 * Turn pasted Markdown into rich content.
 *
 * Only plain text is considered: when the clipboard also carries `text/html` the
 * source app has already said what it means, and ProseMirror's own parser is a
 * better reader of it than this one. And only text that unambiguously *is*
 * Markdown is converted — see `looksLikeMarkdown`. Restructuring someone's prose
 * because it contained an asterisk is a worse failure than pasting a heading as
 * literal `# text`, which the author can fix in one keystroke.
 */
export const MarkdownPaste = /*#__PURE__*/ Extension.create<MarkdownPasteOptions>({
  name: 'markdownPaste',

  addOptions() {
    return { enabled: true, features: {} };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    const editor = this.editor;

    return [
      new Plugin({
        key: markdownPasteKey,
        props: {
          handlePaste(view, event) {
            if (!view.editable || !resolveToggle(options.enabled, true)) return false;

            const clipboard = event.clipboardData;
            if (!clipboard) return false;
            if (clipboard.getData('text/html')) return false;

            const text = clipboard.getData('text/plain');
            if (!text || !looksLikeMarkdown(text)) return false;

            // Inside a code block, plain text is exactly the point — pasting a
            // Markdown sample there must not turn it into headings and lists.
            // 行内 `code` 与代码块同理：斜杠命令也同时检查 marks / storedMarks。
            const { $from } = view.state.selection;
            const { storedMarks } = view.state;
            if ($from.parent.type.name === 'codeBlock') return false;
            if ($from.marks().some((mark) => mark.type.spec.code)) return false;
            if (storedMarks?.some((mark) => mark.type.spec.code)) return false;

            let html: string;
            try {
              html = markdownToHTML(text);
            } catch {
              // 上千层嵌套会爆栈；交给默认粘贴按字面文本落地，至少不丢内容。
              return false;
            }
            // 关掉的 feature 对应的语法不能接管：转换出来的节点没有 schema 承接，
            // ProseMirror 会把它连同内容一起丢掉。
            if (!canRepresent(html, options.features)) return false;

            event.preventDefault();
            editor.commands.insertContent(html);
            return true;
          }
        }
      })
    ];
  }
});
