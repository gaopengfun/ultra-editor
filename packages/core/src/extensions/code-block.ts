import {
  CodeBlockLowlight,
  type CodeBlockLowlightOptions
} from '@tiptap/extension-code-block-lowlight';
import { mergeAttributes, type Attributes, type Editor } from '@tiptap/core';
import type { createLowlight } from 'lowlight';
import { isBrowser } from '../utils/env';
import { createTranslator, type LocaleName, type Messages, type Translator } from '../i18n';
import { ULTRA_EDITOR_OPTIONS_META } from './runtime-options';

/** Structural type for a lowlight instance, without importing the module for it. */
type LowlightRegistry = ReturnType<typeof createLowlight>;

/** 包装对象 → 原始注册表的引用，见 `withoutLanguageGuessing`。 */
const LOWLIGHT_SOURCE = Symbol('ultraEditorLowlightSource');

/**
 * The same highlighter with its language guessing switched off.
 *
 * highlight.js only guesses when a block names no language, and on the short
 * snippets people actually paste it is wrong about half the time — a JavaScript
 * arrow function reads as `ini`, so the trailing semicolon paints as a comment;
 * Go reads as `csharp`. The picker calls an untagged block "PlainText", and this
 * is what makes that label true. A block that names its language is untouched.
 *
 * Delegates through the prototype instead of copying: `loadCommonLanguages`
 * registers grammars on the original afterwards, and those have to stay visible.
 */
export function withoutLanguageGuessing(lowlight: LowlightRegistry): LowlightRegistry {
  return Object.create(lowlight, {
    // 包装对象的身份与原始实例不同，而语言加载状态要按注册表实例归属；
    // 用它把包装对象映射回真正持有状态的那一个。
    [LOWLIGHT_SOURCE]: { value: lowlight },
    highlightAuto: {
      value: (value: string) => ({ type: 'root', children: [{ type: 'text', value }] })
    }
  }) as LowlightRegistry;
}

/** 把包装对象还原成持有语法注册表与加载状态的实例（原始实例原样返回）。 */
const sourceOf = (lowlight: LowlightRegistry): LowlightRegistry =>
  (lowlight as unknown as { [LOWLIGHT_SOURCE]?: LowlightRegistry })[LOWLIGHT_SOURCE] ?? lowlight;

export interface UltraCodeBlockOptions extends CodeBlockLowlightOptions {
  locale: LocaleName;
  messages: Partial<Messages>;
  translator?: () => Translator;
}

const ICON = {
  copy: '<svg class="ue-ico ue-codeblock__ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  copied:
    '<svg class="ue-ico ue-codeblock__ico" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  check:
    '<svg class="ue-menu__check" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>'
};

/**
 * Display names for lowlight's `common` set. Anything a host registers beyond it
 * falls back to the raw highlight.js id, which is the honest thing to show — a
 * guessed label would be worse than `nginx`.
 */
const LANGUAGE_LABELS: Record<string, string> = {
  arduino: 'Arduino',
  bash: 'Bash',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  css: 'CSS',
  diff: 'Diff',
  go: 'Go',
  graphql: 'GraphQL',
  ini: 'INI',
  toml: 'TOML',
  java: 'Java',
  javascript: 'JavaScript',
  json: 'JSON',
  kotlin: 'Kotlin',
  less: 'Less',
  lua: 'Lua',
  makefile: 'Makefile',
  markdown: 'Markdown',
  objectivec: 'Objective-C',
  perl: 'Perl',
  php: 'PHP',
  python: 'Python',
  r: 'R',
  ruby: 'Ruby',
  rust: 'Rust',
  scss: 'SCSS',
  shell: 'Shell',
  sql: 'SQL',
  swift: 'Swift',
  typescript: 'TypeScript',
  vbnet: 'VB.NET',
  wasm: 'WebAssembly',
  xml: 'XML',
  html: 'HTML',
  yaml: 'YAML'
};

/** Variants of a language that only add noise to a picker. */
const HIDDEN_LANGUAGES = /*#__PURE__*/ new Set(['plaintext', 'php-template', 'python-repl']);

/**
 * Aliases highlight.js resolves but never lists.
 *
 * `listLanguages` returns registered grammar *names*, and highlight.js files
 * TOML under `ini` and HTML under `xml` — so neither can reach the picker on its
 * own, while `highlight('toml', …)` paints perfectly well. Left out, the picker
 * makes a TOML author label their block "INI". The highlighting is identical
 * either way; the id and the label are the whole difference, and they are what
 * the author meant.
 */
const LANGUAGE_ALIASES = ['toml', 'html'];

const labelOf = (id: string) => LANGUAGE_LABELS[id] ?? id;

const CODE_BLOCK_NAME = 'codeBlock';

/**
 * 语言包（lowlight 的 common 集合）的加载状态，按注册表实例归属。
 *
 * 不用模块级单例：每个默认 `UltraEditor` 都各自 `createLowlight()`，一台编辑器
 * 重试成功不能把另一台的失败抹掉。宿主自带的注册表从不调用
 * `loadCommonLanguages`，因此始终停在 `idle`——别的实例失败不会让它出现提示，
 * 它的重试也不会往宿主的注册表里注册语言。菜单靠这份状态决定是否提示失败，
 * 否则一次 chunk 失败会静默留下一个只剩 PlainText 的目录。
 */
type LanguagePackStatus = 'idle' | 'loading' | 'ready' | 'failed';

const packStates = /*#__PURE__*/ new WeakMap<object, LanguagePackStatus>();
/** 菜单开着时状态变化要就地重画，而不是等作者关掉再打开。 */
const packListeners = /*#__PURE__*/ new WeakMap<object, Set<() => void>>();

const statusOf = (lowlight: LowlightRegistry): LanguagePackStatus =>
  packStates.get(sourceOf(lowlight)) ?? 'idle';

function setPackStatus(lowlight: LowlightRegistry, next: LanguagePackStatus) {
  const source = sourceOf(lowlight);
  packStates.set(source, next);
  packListeners.get(source)?.forEach((listener) => listener());
}

/**
 * Repaint every code block in the document.
 *
 * The lowlight plugin caches its decorations and only recomputes them when a
 * transaction changes the document, so a grammar registered after the editor was
 * built leaves the blocks already on screen unhighlighted. Re-applying each
 * block's own attributes is the smallest transaction that forces a recompute: it
 * changes nothing, keeps every node's size (so positions taken from the original
 * document stay valid across the walk), stays out of the undo stack, and carries
 * the runtime-options meta so a host does not read it as the author typing.
 */
export function refreshCodeHighlighting(editor: Editor): boolean {
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== CODE_BLOCK_NAME) return;
    tr.setNodeMarkup(pos, undefined, { ...node.attrs });
    return false;
  });
  if (!tr.steps.length) return false;
  editor.view.dispatch(
    tr
      .setMeta('addToHistory', false)
      .setMeta(ULTRA_EDITOR_OPTIONS_META, true)
      // StarterKit's trailing-node plugin appends a paragraph after any document
      // change that leaves a code block last. It is a *document* change it reacts
      // to, and this one is not: without the opt-out, merely registering a grammar
      // would grow the document behind the host's back.
      .setMeta('skipTrailingNode', true)
  );
  return true;
}

/**
 * Register lowlight's common language set into an existing instance, on demand.
 *
 * Those grammars are ~300 KB of parsers, which is why neither the lean core entry
 * nor the Vue component bundles them: an app that never renders a code block
 * should not pay for 37 syntax highlighters. Fetching them the first time an
 * editor is up keeps that promise while still giving the language picker a real
 * catalogue and code an actual highlight.
 *
 * Follow it with `refreshCodeHighlighting` to repaint blocks that were already on
 * screen when the grammars landed.
 */
export async function loadCommonLanguages(lowlight: LowlightRegistry): Promise<void> {
  setPackStatus(lowlight, 'loading');
  try {
    const { default: common } = await import('./common-languages');
    lowlight.register(common);
    setPackStatus(lowlight, 'ready');
  } catch (error) {
    setPackStatus(lowlight, 'failed');
    // 调用方决定怎么处理（挂载时吞掉、菜单里给出重试）；这里不替它做决定。
    throw error;
  }
}

/**
 * Code block with a language picker and a copy button.
 *
 * The chrome is a node view, so it exists only while editing: `renderHTML` still
 * emits a bare `<pre><code class="language-…">`, which is what read-only pages
 * style with content.css. The language is not editor-only state — it rides on
 * CodeBlock's existing `language` attribute and survives the round trip.
 */
export const UltraCodeBlock = /*#__PURE__*/ CodeBlockLowlight.extend<UltraCodeBlockOptions>({
  addOptions() {
    // `parent` is optional on the type but always present on an extended node —
    // without the cast every inherited option would widen to optional.
    return {
      ...(this.parent?.() as CodeBlockLowlightOptions),
      locale: 'zh-CN' as LocaleName,
      messages: {},
      translator: undefined
    };
  },

  addAttributes() {
    const inherited = this.parent?.() as Attributes;
    // Upstream always declares `language` with a `parseHTML`; the cast is for the
    // type, not for a shape this node can be built without.
    const fromClass = inherited.language.parseHTML as (element: HTMLElement) => string | null;
    return {
      ...inherited,
      language: {
        ...inherited.language,
        // Two places to read from, because two places write. `data-language` on
        // the `<pre>` is what this editor emits; the `language-` class on the
        // `<code>` is what the rest of the world emits — the Markdown parser's
        // fenced blocks, every document saved before this attribute existed, and
        // anything pasted in from elsewhere.
        parseHTML: (element: HTMLElement) =>
          element.getAttribute('data-language') || fromClass(element)
      }
    };
  },

  /**
   * `data-language` on the `<pre>`, alongside the class upstream puts on the
   * `<code>`.
   *
   * The class is the only record upstream keeps, and it is the first casualty of
   * an HTML sanitiser: allow-lists rarely carry an entry for `class`, so a saved
   * document comes back with the language gone. A data attribute on the element
   * that *is* the code block survives that, and gives a read-only page something
   * to label or style the block with.
   */
  renderHTML({ node, HTMLAttributes }) {
    const language = (node.attrs.language as string | null) ?? null;
    return [
      'pre',
      mergeAttributes(
        this.options.HTMLAttributes,
        HTMLAttributes,
        language ? { 'data-language': language } : {}
      ),
      ['code', { class: language ? `${this.options.languageClassPrefix}${language}` : null }, 0]
    ];
  },

  addNodeView() {
    if (!isBrowser()) return null;

    const fallback: Translator = createTranslator(this.options.locale, this.options.messages);
    const t = () => this.options.translator?.() ?? fallback;
    const prefix = this.options.languageClassPrefix;
    // 重试要把语言重新注册进同一个注册表，所以这里保留完整类型，而不是只取
    // 菜单需要的两个方法。
    const lowlight = this.options.lowlight as LowlightRegistry;
    // Read per open, not once at construction: the default language set is
    // fetched after the editor exists, and a catalogue frozen here would stay
    // empty for the lifetime of the document.
    //
    // A Set, so an alias that highlight.js one day promotes to a grammar of its
    // own lands in the list once rather than twice. Each one is gated on being
    // registered: a host that brings its own language set must never be offered
    // a choice that paints nothing.
    const listLanguages = () => {
      const ids = new Set(lowlight.listLanguages().filter((id) => !HIDDEN_LANGUAGES.has(id)));
      LANGUAGE_ALIASES.forEach((id) => {
        if (lowlight.registered(id)) ids.add(id);
      });
      return [...ids].sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
    };

    return ({ editor, node, getPos }) => {
      const dom = document.createElement('div');
      dom.className = 'ue-codeblock';

      const bar = document.createElement('div');
      bar.className = 'ue-codeblock__bar';
      bar.setAttribute('contenteditable', 'false');

      const pre = document.createElement('pre');
      const contentDOM = document.createElement('code');
      pre.appendChild(contentDOM);

      // The closed-over node and position go stale as soon as anything above this
      // block changes — resolve both on every action instead.
      // Tiptap always hands a node view a `getPos` function, and a live position
      // always resolves back to this node — the two fallbacks below only cover a
      // torn-down view, which already leaves through the `pos == null` arm.
      const current = () => {
        /* v8 ignore next */
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos == null) return null;
        const found = editor.state.doc.nodeAt(pos);
        /* v8 ignore next */
        return found && found.type.name === node.type.name ? { pos, node: found } : null;
      };

      /* Language picker ---------------------------------------------------- */

      let language: string | null = (node.attrs.language as string | null) ?? null;

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'ue-codeblock__lang';
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.title = t()('codeBlock.language');

      // A native <select> renders an OS popup: it takes the control's own colour
      // into its options, ignores the editor's surface, and drops a 35-row list
      // over the page. This is the same menu the rest of the editor uses.
      const list = document.createElement('div');
      list.className = 'ue-menu ue-codeblock__langs';
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', t()('codeBlock.language'));

      const options: Array<{ id: string | null; item: HTMLButtonElement }> = [];

      const addOption = (id: string | null, label: string) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'ue-menu__item';
        item.setAttribute('role', 'option');
        const text = document.createElement('span');
        text.className = 'ue-menu__label';
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener('mousedown', (event) => event.preventDefault());
        item.addEventListener('click', () => {
          setLanguage(id);
          closeList();
        });
        list.appendChild(item);
        options.push({ id, item });
      };

      /**
       * 语言包加载失败后的重试：重新拉取并重绘。
       *
       * 成功后 `refreshCodeHighlighting` 会带 runtime-options meta 派发一次事务，
       * 打开着的菜单因此就地重建；已销毁的编辑器不能再碰，否则会对着死掉的
       * view 派发。
       */
      const retryLanguages = async () => {
        try {
          await loadCommonLanguages(lowlight);
        } catch {
          // 仍然失败：状态监听器会把提示和重试按钮画回来，作者可以再试。
          return;
        }
        if (!editor.isDestroyed) refreshCodeHighlighting(editor);
      };

      /** 失败提示不是菜单项：它不能被选中，只能重试。 */
      const buildLanguageError = () => {
        const row = document.createElement('div');
        row.className = 'ue-codeblock__lang-error';
        // listbox 里只应有 option；这一行是提示，不参与 roving focus。
        row.setAttribute('role', 'presentation');
        const text = document.createElement('span');
        text.className = 'ue-codeblock__lang-error-text';
        text.textContent = t()('codeBlock.languagesFailed');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'ue-codeblock__lang-retry';
        retry.textContent = t()('codeBlock.retry');
        retry.addEventListener('mousedown', (event) => event.preventDefault());
        retry.addEventListener('click', () => void retryLanguages());
        row.append(text, retry);
        return row;
      };

      // Built on first open rather than with the node view. Eagerly, a document
      // with fifty code blocks would create fifty menus' worth of buttons nobody
      // asked to see; lazily, the signature check also picks up grammars that
      // were registered after this block was drawn.
      let built = '';
      const buildOptions = () => {
        const ids = listLanguages();
        // 失败态也进签名：重试成功或再次失败后，开着的菜单要跟着重画。
        const status = statusOf(lowlight);
        const signature = `${ids.join(',')}|${status}`;
        if (signature === built && options.length) return;
        built = signature;
        options.length = 0;
        list.replaceChildren();
        addOption(null, t()('codeBlock.plain'));
        ids.forEach((id) => addOption(id, labelOf(id)));
        if (status === 'failed') list.appendChild(buildLanguageError());
      };

      /**
       * 就地重建会把当前获得焦点的按钮从文档里摘掉，焦点随之掉回 body；把焦点
       * 放回菜单里：失败态指向重试按钮，否则指向块当前的语言项。
       */
      const focusCurrent = () => {
        const target =
          statusOf(lowlight) === 'failed'
            ? list.querySelector<HTMLButtonElement>('.ue-codeblock__lang-retry')!
            : (options.find((option) => option.id === language)?.item ?? options[0]!.item);
        target.focus();
      };

      const syncOptions = () => {
        options.forEach(({ id, item }) => {
          const active = id === language;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-selected', String(active));
          item.querySelector('.ue-menu__check')?.remove();
          if (active) item.insertAdjacentHTML('beforeend', ICON.check);
        });
      };

      let open = false;

      const place = () => {
        const anchor = trigger.getBoundingClientRect();
        const gap = 6;
        const height = list.offsetHeight;
        const width = list.offsetWidth;
        // Flip above the bar when the block sits near the bottom of the window.
        const below = anchor.bottom + gap;
        const top = below + height > window.innerHeight - gap ? anchor.top - gap - height : below;
        list.style.top = `${Math.max(gap, top)}px`;
        list.style.left = `${Math.max(gap, Math.min(anchor.left, window.innerWidth - width - gap))}px`;
      };

      const onOutside = (event: MouseEvent) => {
        if (!list.contains(event.target as Node) && !trigger.contains(event.target as Node)) {
          closeList();
        }
      };
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        closeList();
        trigger.focus();
      };
      // The editor scrolls under a menu pinned to the viewport, so close rather
      // than let the list drift away from the block it belongs to. The list's own
      // scrolling is not that: it fires here too, and closing on it would shut the
      // menu the moment a wheel touched it — or the moment it scrolled the active
      // language into view on open.
      const onScroll = (event: Event) => {
        if (event.target === list) return;
        closeList();
      };

      function openList() {
        // The trigger is the only caller and it already picks between open and
        // close, so this never sees an open list.
        /* v8 ignore next */
        if (open) return;
        open = true;
        buildOptions();
        syncOptions();
        document.body.appendChild(list);
        place();
        trigger.setAttribute('aria-expanded', 'true');
        const active = options.find((option) => option.id === language)?.item ?? options[0]?.item;
        // Optional call, not optional element: jsdom has no scrollIntoView.
        active?.scrollIntoView?.({ block: 'nearest' });
        active?.focus();
        window.addEventListener('mousedown', onOutside, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onScroll);
      }

      function closeList() {
        if (!open) return;
        open = false;
        list.remove();
        trigger.setAttribute('aria-expanded', 'false');
        window.removeEventListener('mousedown', onOutside, true);
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
      }

      // 加载状态可能在菜单打开期间翻转（作者在 chunk 还在飞的时候打开了它，
      // 或者重试失败/成功）：就地重画，别让提示等到下次打开才出现。
      const onPackStatus = () => {
        if (!open) return;
        buildOptions();
        syncOptions();
        place();
        focusCurrent();
      };
      // 状态按注册表实例归属；监听也要挂在同一个实例上，别的实例的变化与
      // 本菜单无关。
      const packKey = sourceOf(lowlight);
      const packListenerSet = packListeners.get(packKey) ?? new Set<() => void>();
      packListenerSet.add(onPackStatus);
      packListeners.set(packKey, packListenerSet);

      // Roving focus, so the list is operable without a mouse.
      list.addEventListener('keydown', (event) => {
        const items = options.map((option) => option.item);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          items[(index + 1) % items.length]?.focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          items[(index - 1 + items.length) % items.length]?.focus();
        }
      });

      function setLanguage(next: string | null) {
        // `setEditable(false, false)` 不派发 update，`syncEditable` 收不到通知，
        // 选择器会保持可用；守卫必须在写入入口上，不能只依赖事件同步。
        if (!editor.isEditable) return;
        const target = current();
        if (!target) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(target.pos, undefined, {
            ...target.node.attrs,
            language: next
          })
        );
        editor.view.focus();
      }

      trigger.addEventListener('mousedown', (event) => event.preventDefault());
      trigger.addEventListener('click', () => (open ? closeList() : openList()));

      const syncLanguage = (next: string | null) => {
        language = next;
        trigger.textContent = next ? labelOf(next) : t()('codeBlock.plain');
        // 只在真正变化时写 class：把同名类再写一遍也会产生一条 attribute mutation，
        // ProseMirror 的 DOMObserver 会把它当成文档被外部改动，重读该节点并重建
        // 节点视图——重试成功后正开着的语言菜单会因此被销毁。
        const className = next ? `${prefix}${next}` : '';
        if (contentDOM.className !== className) contentDOM.className = className;
        if (open) syncOptions();
      };

      /* Copy --------------------------------------------------------------- */

      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'ue-codeblock__copy';

      const copyLabel = document.createElement('span');
      const renderCopy = (copied: boolean) => {
        copy.innerHTML = copied ? ICON.copied : ICON.copy;
        copyLabel.textContent = copied ? t()('codeBlock.copied') : t()('codeBlock.copy');
        copy.appendChild(copyLabel);
        copy.classList.toggle('is-copied', copied);
      };
      renderCopy(false);

      let copiedTimer: ReturnType<typeof setTimeout> | undefined;
      copy.addEventListener('mousedown', (event) => event.preventDefault());
      copy.addEventListener('click', async () => {
        const target = current();
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.node.textContent);
        } catch {
          return; // Denied permission — say nothing rather than claim a copy that never happened.
        }
        renderCopy(true);
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => renderCopy(false), 1500);
      });

      /* Assembly ----------------------------------------------------------- */

      bar.append(trigger);
      // 没有剪贴板就干脆不显示按钮。在不安全来源上点了毫无反应的复制控件，
      // 比根本不提供更糟——而且 `hidden` 也不够，作者 CSS 能把它重新显示出来。
      if (navigator.clipboard) bar.append(copy);
      dom.append(bar, pre);

      // `setEditable` emits an update, which is how the picker learns it should
      // stop being operable in a read-only editor.
      const syncEditable = () => {
        trigger.disabled = !editor.isEditable;
        if (trigger.disabled) closeList();
      };
      editor.on('update', syncEditable);

      const syncRuntimeOptions = ({
        transaction
      }: {
        transaction: import('@tiptap/pm/state').Transaction;
      }) => {
        if (!transaction.getMeta(ULTRA_EDITOR_OPTIONS_META)) return;
        trigger.title = t()('codeBlock.language');
        list.setAttribute('aria-label', t()('codeBlock.language'));
        // The same meta rides a locale change and a grammar registration, and
        // both invalidate the menu: one changes the "plain text" label, the other
        // changes the catalogue. Discard it either way, and rebuild in place when
        // the user is looking at it — the list's height moves, so re-place it too.
        built = '';
        if (open) {
          buildOptions();
          syncOptions();
          place();
          // 重建换掉了菜单里的按钮，焦点会掉回 body；重试成功的重绘也走这里。
          focusCurrent();
        }
        syncLanguage(language);
        renderCopy(copy.classList.contains('is-copied'));
      };
      editor.on('transaction', syncRuntimeOptions);

      syncLanguage(language);
      syncEditable();

      return {
        dom,
        contentDOM,
        update: (updatedNode) => {
          // ProseMirror only calls a node view's `update` when the incoming node has
          // the same type (CustomNodeViewDesc gates on `this.node.type == node.type`
          // unless the spec opts into `multiType`, which this one does not).
          /* v8 ignore next */
          if (updatedNode.type !== node.type) return false;
          syncLanguage((updatedNode.attrs.language as string | null) ?? null);
          return true;
        },
        stopEvent: (event) =>
          bar.contains(event.target as Node) || list.contains(event.target as Node),
        ignoreMutation: (mutation) => {
          if (mutation.type === 'selection') return false;
          return !contentDOM.contains(mutation.target as Node);
        },
        destroy: () => {
          closeList();
          clearTimeout(copiedTimer);
          packListeners.get(packKey)?.delete(onPackStatus);
          editor.off('update', syncEditable);
          editor.off('transaction', syncRuntimeOptions);
        }
      };
    };
  }
});
