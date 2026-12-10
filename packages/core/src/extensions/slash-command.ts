import { Extension, type Editor, type Range } from '@tiptap/core';
import { Suggestion, exitSuggestion, type SuggestionOptions } from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import { resolveToggle, type AITask, type Toggle } from '../ai/types';
import type { MessageKey } from '../i18n';

export type SlashGroup = 'basic' | 'insert' | 'ai';

export interface SlashContext {
  editor: Editor;
  range: Range;
  /** Hand control to the host's AI surface — core owns no UI. */
  ai: (task: AITask, instruction?: string) => void;
}

export interface SlashItem {
  key: string;
  group: SlashGroup;
  /** i18n key resolved by the rendering layer, so one item list serves all locales. */
  labelKey: MessageKey;
  /** Extra words that should match this item when typed after the slash. */
  keywords: string[];
  icon: string;
  run: (context: SlashContext) => void;
}

export const slashCommandKey = /*#__PURE__*/ new PluginKey('ueSlashCommand');

/**
 * 让 Suggestion 插件真正退出，用于外部点击/滚动关掉面板的场景。
 *
 * 只把渲染层的 `visible` 置 false 不够：插件仍处于 active，装饰节点留在文档里，
 * 键盘处理也还挂着，直到作者把 `/query` 删掉才自然结束。这里只发一个退出 meta，
 * 完全不碰文档——关闭面板不能以删除作者已经输入的查询文本为代价。
 */
export function dismissSlash(editor: Editor): void {
  exitSuggestion(editor.view, slashCommandKey);
}

/** Item catalogue. Filtered by the host via `SlashCommandOptions.items`. */
export const DEFAULT_SLASH_ITEMS: SlashItem[] = [
  {
    key: 'h1',
    group: 'basic',
    labelKey: 'toolbar.h1',
    keywords: ['h1', 'heading', 'title', 'biaoti'],
    icon: 'h1',
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setNode('heading', { level: 1 }).run()
  },
  {
    key: 'h2',
    group: 'basic',
    labelKey: 'toolbar.h2',
    keywords: ['h2', 'heading', 'biaoti'],
    icon: 'h2',
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setNode('heading', { level: 2 }).run()
  },
  {
    key: 'h3',
    group: 'basic',
    labelKey: 'toolbar.h3',
    keywords: ['h3', 'heading', 'biaoti'],
    icon: 'h3',
    run: ({ editor, range }) =>
      editor.chain().focus().deleteRange(range).setNode('heading', { level: 3 }).run()
  },
  {
    key: 'bulletList',
    group: 'basic',
    labelKey: 'toolbar.bulletList',
    keywords: ['ul', 'list', 'bullet', 'liebiao'],
    icon: 'bulletList',
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBulletList().run()
  },
  {
    key: 'orderedList',
    group: 'basic',
    labelKey: 'toolbar.orderedList',
    keywords: ['ol', 'list', 'number', 'liebiao'],
    icon: 'orderedList',
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleOrderedList().run()
  },
  {
    key: 'blockquote',
    group: 'basic',
    labelKey: 'toolbar.blockquote',
    keywords: ['quote', 'yinyong'],
    icon: 'quote',
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBlockquote().run()
  },
  {
    key: 'codeBlock',
    group: 'basic',
    labelKey: 'toolbar.codeBlock',
    keywords: ['code', 'daima'],
    icon: 'code',
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run()
  },
  {
    key: 'table',
    group: 'insert',
    labelKey: 'toolbar.table',
    keywords: ['table', 'grid', 'biaoge'],
    icon: 'table',
    run: ({ editor, range }) =>
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
        .run()
  },
  {
    key: 'columns',
    group: 'insert',
    labelKey: 'toolbar.columns',
    keywords: ['columns', 'card', 'fenlan'],
    icon: 'columns',
    run: ({ editor, range }) => {
      // `insertColumns` 在栏内返回 false，但同一 chain 里更早的 `deleteRange` 已经
      // 提交——查询文本会被吞掉，且什么都不插入。先探测能力，不可行就原样保留。
      if (!editor.can().insertColumns(2)) return false;
      editor.chain().focus().deleteRange(range).insertColumns(2).run();
    }
  },
  {
    key: 'hr',
    group: 'insert',
    labelKey: 'toolbar.hr',
    keywords: ['hr', 'divider', 'fengexian'],
    icon: 'hr',
    run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHorizontalRule().run()
  },
  {
    key: 'ai-continue',
    group: 'ai',
    labelKey: 'ai.continue',
    keywords: ['ai', 'continue', 'xuxie'],
    icon: 'ai',
    run: ({ editor, range, ai }) => {
      editor.chain().focus().deleteRange(range).run();
      ai('continue');
    }
  },
  {
    key: 'ai-write',
    group: 'ai',
    labelKey: 'ai.write',
    keywords: ['ai', 'write', 'xie'],
    icon: 'ai',
    run: ({ editor, range, ai }) => {
      editor.chain().focus().deleteRange(range).run();
      ai('write');
    }
  }
];

export interface SlashCommandOptions {
  items: SlashItem[] | (() => SlashItem[]);
  /** Runtime toggle; the plugin stays mounted so it can be enabled later. */
  enabled: Toggle;
  /** Called when a slash item wants AI; the host opens its prompt/preview UI. */
  onAI: (task: AITask, instruction?: string) => void;
  /** Supplied by the framework adapter — core never renders a menu itself. */
  render: SuggestionOptions<SlashItem>['render'];
  /** Match items by label too; the adapter passes a locale-aware resolver. */
  labelOf: (item: SlashItem) => string;
  /**
   * Whether AI entries should appear. A getter, not a boolean: the palette is
   * built once, but a provider can show up later.
   *
   * The palette itself does not depend on AI — `/table`, `/h1` and friends work
   * in an editor with no provider at all; only the AI group hides.
   */
  hasAI: () => boolean;
}

/**
 * `/` command palette.
 *
 * The item list, the AI hook and the renderer are all injected, which is what
 * lets a Vue adapter render a Vue menu and a future React adapter render a
 * React one over the exact same command set.
 */
export const SlashCommand = /*#__PURE__*/ Extension.create<SlashCommandOptions>({
  name: 'slashCommand',

  addOptions() {
    return {
      items: DEFAULT_SLASH_ITEMS,
      enabled: true,
      onAI: () => {},
      render: () => ({}),
      labelOf: (item) => item.key,
      hasAI: () => false
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;

    return [
      Suggestion<SlashItem>({
        editor: this.editor,
        char: '/',
        pluginKey: slashCommandKey,
        allowSpaces: false,
        startOfLine: false,
        // 代码里的 `/` 是字面字符——除号、正则、路径或注释——而不是命令调用。
        // 在这里打开面板后，按一次 Enter 就会把整个代码块变成标题。
        allow: ({ state }) => {
          if (!resolveToggle(options.enabled)) return false;
          const { $from } = state.selection;
          const { storedMarks } = state;
          if ($from.parent.type.spec.code) return false;
          // 行内 code mark 同理。storedMarks 还没写进文档，但空选区上打 code 后
          // 输入的字符会带 mark，所以也要拦。
          if ($from.marks().some((mark) => mark.type.spec.code)) return false;
          return !storedMarks?.some((mark) => mark.type.spec.code);
        },

        items: ({ query }) => {
          const items = typeof options.items === 'function' ? options.items() : options.items;
          const pool = options.hasAI() ? items : items.filter((item) => item.group !== 'ai');

          const needle = query.trim().toLowerCase();
          if (!needle) return pool;
          return pool.filter((item) => {
            if (item.key.toLowerCase().includes(needle)) return true;
            if (options.labelOf(item).toLowerCase().includes(needle)) return true;
            return item.keywords.some((keyword) => keyword.toLowerCase().includes(needle));
          });
        },

        command: ({ editor, range, props }) => {
          // `allow` 只在事务里重算。面板打开后宿主切只读、或让 `enabled` getter
          // 变成 false，都不产生事务：state.active 仍是 true，渲染层手里的 props
          // 也还活着。执行时必须自己复查，否则会把只读文档改写掉。
          if (!editor.isEditable) return false;
          if (!resolveToggle(options.enabled, true)) return false;
          props.run({ editor, range, ai: options.onAI });
        },

        render: options.render
      })
    ];
  }
});
