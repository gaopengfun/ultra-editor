import type { Extensions } from '@tiptap/core';
import { StarterKit } from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Placeholder } from '@tiptap/extension-placeholder';
import { Table } from '@tiptap/extension-table';
import type { createLowlight } from 'lowlight';

import { ImageFigure, DEFAULT_IMAGE_RESIZE } from './extensions/image-figure';
import { UltraCodeBlock, withoutLanguageGuessing } from './extensions/code-block';
import { Column, ColumnBlock } from './extensions/columns';
import { ColorTableCell, ColorTableHeader } from './extensions/table-cells';
import { ResizableTableRow } from './extensions/table-row';
import { ImageUpload, type UploadError } from './extensions/image-upload';
import { MarkdownPaste } from './extensions/markdown-paste';
import { AIStream } from './extensions/ai-stream';
import { GhostText } from './extensions/ghost-text';
import {
  SlashCommand,
  DEFAULT_SLASH_ITEMS,
  type SlashCommandOptions
} from './extensions/slash-command';
import {
  DEFAULT_MAX_IMAGE_SIZE,
  DEFAULT_UPLOAD_CONCURRENCY,
  dataUrlUpload,
  type UploadOptions
} from './upload';
import { createTranslator, type LocaleName, type Messages, type Translator } from './i18n';
import { resolveProvider, type AIProviderSource, type Toggle } from './ai/types';

export type LowlightInstance = ReturnType<typeof createLowlight>;

export interface UltraKitAIOptions {
  /**
   * Without a provider every AI surface stays hidden. Pass a getter if the
   * provider is resolved after the editor is created.
   */
  provider?: AIProviderSource;
  /**
   * The `/` palette. It needs a renderer from the framework adapter, but its
   * non-AI commands remain available without a provider.
   *
   * 默认 `hasAI` 要求 provider 与 onAI 同时存在；宿主自定义 hasAI 优先。
   */
  slash?: Partial<SlashCommandOptions>;
  /** Idle autocomplete. Off unless explicitly enabled because it spends tokens unprompted. */
  ghostText?: {
    enabled?: Toggle;
    delay?: number | (() => number);
    minChars?: number;
    contextLength?: number;
    locale?: string | (() => string);
    hint?: string | (() => string);
  };
}

/**
 * @deprecated 保留它只是为了兼容既有导入；1.x 内不能收窄公开类型。`createUltraKit`
 *   不读取 `fetchImage`（core 扩展不会发起旋转 / 裁切），真正使用它的是 Vue 组件。
 */
export type KitUploadOptions = UploadOptions;

export interface UltraKitOptions {
  /** Empty-document hint. Defaults to the locale's placeholder string. */
  placeholder?: string | (() => string);
  locale?: LocaleName;
  messages?: Partial<Messages>;
  /** Live translator supplied by a framework adapter when locale can change at runtime. */
  translator?: () => Translator;
  /** Image upload seam. Without an upload handler, images are stored as data URLs. */
  upload?: UploadOptions;
  /** Called when an upload is rejected or fails, so the host can surface it. */
  onUploadError?: (error: UploadError) => void;
  /** Pre-configured syntax highlighter. The full entry defaults to lowlight's common set. */
  lowlight?: LowlightInstance;
  /**
   * Convert pasted Markdown into rich content. On by default; accepts a getter so
   * a host can flip it without rebuilding the editor.
   */
  markdownPaste?: Toggle;
  ai?: UltraKitAIOptions;
  /** Turn feature groups off wholesale. All groups default to enabled. */
  features?: {
    image?: boolean;
    columns?: boolean;
    table?: boolean;
    codeBlock?: boolean;
    color?: boolean;
    markdown?: boolean;
  };
}

/**
 * Framework-agnostic extension assembly shared by the full and lean package
 * entries. It deliberately has no runtime dependency on lowlight's common set.
 */
export function createUltraKitWithLowlight(
  options: UltraKitOptions,
  defaultLowlight: () => LowlightInstance
): Extensions {
  const features = {
    image: true,
    columns: true,
    table: true,
    codeBlock: true,
    color: true,
    markdown: true,
    ...options.features
  };

  const fallback = createTranslator(options.locale ?? 'zh-CN', options.messages);
  const t = options.translator ?? (() => fallback);
  // 这里不能走 `resolveUploadOptions`：它会在构建期把 maxSize / concurrency 的
  // getter 求值，而晚绑定的宿主往往要等编辑器创建之后才准备好它们，一次抛错就会
  // 让整个 kit 建不起来。getter 原样交给扩展，由它在每次使用时解析。
  const uploadOptions = options.upload ?? {};

  const extensions: Extensions = [
    StarterKit.configure({
      codeBlock: false,
      link: { openOnClick: false }
    }),
    Placeholder.configure({
      placeholder:
        options.placeholder ??
        (options.translator ? () => t()('editor.placeholder') : fallback('editor.placeholder'))
    })
  ];

  if (features.image) {
    extensions.push(
      ImageFigure.configure({
        inline: false,
        allowBase64: true,
        resize: { ...DEFAULT_IMAGE_RESIZE }
      }),
      ImageUpload.configure({
        upload: uploadOptions.upload ?? dataUrlUpload,
        maxSize: uploadOptions.maxSize ?? DEFAULT_MAX_IMAGE_SIZE,
        concurrency: uploadOptions.concurrency ?? DEFAULT_UPLOAD_CONCURRENCY,
        accept: uploadOptions.accept ?? ['image/'],
        onError: options.onUploadError
      })
    );
  }

  if (features.columns) {
    extensions.push(
      ColumnBlock.configure({
        locale: options.locale ?? 'zh-CN',
        messages: options.messages ?? {},
        translator: options.translator
      }),
      Column
    );
  }

  if (features.table) {
    extensions.push(
      Table.configure({ resizable: true }),
      ResizableTableRow,
      ColorTableHeader,
      ColorTableCell
    );
  }

  if (features.color) {
    extensions.push(TextStyle, Color.configure({ types: [TextStyle.name] }));
  }

  if (features.codeBlock) {
    extensions.push(
      UltraCodeBlock.configure({
        lowlight: withoutLanguageGuessing(options.lowlight ?? defaultLowlight()),
        locale: options.locale ?? 'zh-CN',
        messages: options.messages ?? {},
        translator: options.translator
      })
    );
  }

  if (features.markdown) {
    extensions.push(MarkdownPaste.configure({ enabled: options.markdownPaste ?? true, features }));
  }

  extensions.push(AIStream);

  const ai = options.ai;
  const slash = ai?.slash;
  if (slash?.render && slash.enabled !== false) {
    // 未注册的 feature 背后也没有对应命令，而 Tiptap 的 chain 遇到未知命令会
    // 抛错而不是跳过。过滤内置目录，让 `features` 仍然是一个完整的开关；
    // 宿主自己提供 `items` 时，同样由它承担这份责任。
    const defaultSlashItems =
      features.table && features.columns && features.codeBlock
        ? DEFAULT_SLASH_ITEMS
        : DEFAULT_SLASH_ITEMS.filter((item) => {
            if (item.key === 'table') return features.table;
            if (item.key === 'columns') return features.columns;
            if (item.key === 'codeBlock') return features.codeBlock;
            return true;
          });
    extensions.push(
      SlashCommand.configure({
        items: slash.items ?? defaultSlashItems,
        enabled: slash.enabled ?? true,
        onAI: slash.onAI ?? (() => {}),
        labelOf: slash.labelOf ?? ((item) => t()(item.labelKey)),
        // 只有 provider 没有 onAI 时，AI 斜杠项点了只会删掉查询文本。可见性
        // 同时绑在两者上；宿主自己给的 hasAI 仍然最优先。
        hasAI:
          slash.hasAI ??
          (() => !!resolveProvider(ai?.provider) && typeof slash.onAI === 'function'),
        render: slash.render
      })
    );
  }

  if (ai) {
    const ghost = ai.ghostText;
    extensions.push(
      GhostText.configure({
        provider: ai.provider ?? null,
        enabled: ghost?.enabled ?? false,
        delay: ghost?.delay ?? 800,
        minChars: ghost?.minChars ?? 8,
        contextLength: ghost?.contextLength ?? 2000,
        locale: ghost?.locale ?? options.locale ?? 'zh-CN',
        hint:
          ghost?.hint ?? (options.translator ? () => t()('ai.ghostHint') : fallback('ai.ghostHint'))
      })
    );
  }

  return extensions;
}
