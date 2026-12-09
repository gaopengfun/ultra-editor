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

const IMAGE_SYNTAX = /!\[[^\]]*\]\(/;
const TABLE_DIVIDER = /\|\s*:?-+:?\s*\|/;
const FENCE = /^\s{0,3}(?:```|~~~)/m;

/**
 * 转换结果会含 schema 不支持的节点时，宁可不接管。
 *
 * 原样落地只是「没变富文本」，插图/表格被 ProseMirror 静默丢弃却是真的丢内容。
 */
function canRepresent(text: string, features: MarkdownPasteFeatures): boolean {
  return !(
    (features.image === false && IMAGE_SYNTAX.test(text)) ||
    (features.table === false && TABLE_DIVIDER.test(text)) ||
    (features.codeBlock === false && FENCE.test(text))
  );
}

export const markdownPasteKey = new PluginKey('ueMarkdownPaste');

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
export const MarkdownPaste = Extension.create<MarkdownPasteOptions>({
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
            // 关掉的 feature 对应的语法不能接管：转换出来的节点没有 schema 承接，
            // ProseMirror 会把它连同内容一起丢掉。
            if (!canRepresent(text, options.features)) return false;

            // Inside a code block, plain text is exactly the point — pasting a
            // Markdown sample there must not turn it into headings and lists.
            if (view.state.selection.$from.parent.type.name === 'codeBlock') return false;

            event.preventDefault();
            editor.commands.insertContent(markdownToHTML(text));
            return true;
          }
        }
      })
    ];
  }
});
