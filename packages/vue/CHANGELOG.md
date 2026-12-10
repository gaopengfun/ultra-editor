# @ultra-editor/vue

## 1.2.1

### Patch Changes

- d41c99f: - 选区气泡新增纯键盘路径：`Alt+F10` 聚焦工具栏，方向键 / Home / End 漫游，
  `Esc` 收起并把焦点还给编辑器；`role="toolbar"` + roving tabindex，AI 子菜单
  支持方向键导航。`Tab` 继续保持列表缩进语义，不作为浮层入口。
  - 新增 `Mod+K` 打开链接对话框（与主流编辑器一致）。
  - 新增 i18n 文案 `toolbar.selection`（中英）。
- d56c7f2: 修复 Markdown 往返、AI 流式与只读边界的若干正确性问题：

  - Markdown：宿主自定义 textblock 的块首语法字符（`#`、`-`、`1.`、`>`）现在与段落
    一样转义，源码模式一进一出不再把 `lede` 之类的节点换成标题 / 列表 / 引用。
  - Markdown：链接 / 图片的 destination 与 title 里的反引号会转义，不再被解析成
    代码段；链接包住行内图片时也保留链接。
  - Markdown：块级图片不再被包进段落（源码模式往返不再多出空段落）；行首的
    `===` 会转义，不再被读成 setext 标题；语言名含反引号的代码块改用波浪号围栏。
  - Markdown：空列表项、空引用、以块级图片开头的列表项都输出 schema 合法的 HTML，
    粘贴这类 Markdown 不再抛 `RangeError` 丢内容。
  - 安全：链接 / 图片的协议白名单改为检查反斜杠转义还原后的 URL，
    `[x](javascript\:alert(1))` 不再绕过检查生成可执行的 `href`。
  - AI 流式：`aiStreamSet` 的增量渲染先归一化 CRLF，跨 chunk 的 `\r\n\r\n` 段落
    分隔不再被并成一段，也不再写入字面 `\r`；流式与丢弃事务不再触发 trailing-node
    补段落。
  - AI 转换：流式结果里的 CRLF 按段落 / 硬换行处理，不再把 `\r` 写进文档；预览按帧
    合帧，长输出不再逐 chunk 全量重绘。
  - AI 转换：光标型目标在宿主整篇替换文档后失效，接受结果时不再覆盖宿主刚写入
    的内容；作者在光标处输入的文字也不会被 AI 结果替换。
  - 幽灵补全：宿主在生成期间关闭补全后，在途建议会立即清除，`Tab` 不再接受。
  - 代码块：`setEditable(false, false)` 不派发 update 时，语言选择器也不能改写只读
    文档。
  - Markdown：表格单元格里的嵌套块（列表/引用/分栏）拍平时用空格分隔，不再把相邻
    词粘成一个；只含 `<` 的 URL 仍用 `<...>` 包裹，链接不再丢失；反斜杠转义覆盖
    全部 ASCII 标点。
  - Markdown 粘贴：feature 门禁改为检查解析结果（省略外侧竖线的表格、引用里的围栏
    不再漏判），行内 `code` 中粘贴不再重构文档；极端嵌套导致解析爆栈时退化为字面
    文本而不是丢内容。
  - 图片缩放：只配置 `minHeight` 时不再用 `undefined` 覆盖库的默认最小宽度，非等比
    拖拽不再静默失效。
  - AI 转换：`write` 等 insert 型任务在 prompt 阶段文档变短后提交不再抛 `RangeError`；
    只读编辑器上不会启动会写文档的生成。
  - 链接对话框：打开期间宿主切只读后点「确定」不再改写文档。
  - 浮层层级：斜杠面板与气泡 AI 子菜单接入叠放栈，一次 Escape 只关最上面那层，
    不再连坐丢弃 AI 结果。
  - 图片上传：构建后从未 `run()` 的命令链不再把图片偷偷插进后续事务；剪贴板同时
    带富文本时交给默认粘贴，不再只取图片丢掉文字。
  - 编辑器与阅读态样式对齐：代码块统一折行、表格上下间距一致、语言角标不再压住
    首行；补上 `color-scheme` 与只读页主题底色。
  - 裁剪器：窗口外松开鼠标后残留的拖拽监听会自行收尾，移动指针不再继续改裁剪框。

- 8d63132: - 图片节点视图不再各自挂 `editor.on('update')` 与常驻 document 触摸监听：同一编辑器
  只保留一个 update 监听，`touchend` / `touchcancel` 仅在一次触摸拖拽期间挂载。
  - 斜杠面板把 `aria-controls` / `aria-expanded` / `aria-activedescendant` 挂到编辑器
    元素上（焦点在编辑器里，挂在 listbox 上读屏器无效）。
  - 文档补充 Markdown 往返的降级矩阵。
- 0277c9f: - 双格式包为 CJS 消费者补齐 `.d.cts` 声明，相对导入补扩展名（`.js` / `.cjs`），
  修复 `node16` / `nodenext` 下的 TS1479、TS2834、TS2307；发布构建关闭指向
  未发布源码的 `declarationMap`。
  - 新增 `@ultra-editor/core/utils` 纯工具入口：不引 Tiptap / ProseMirror，
    只取浏览器判断、URL 白名单等工具时不再打包整棵编辑器依赖；扩展定义补
    `/*#__PURE__*/` 标注，改善消费者 tree-shaking。
  - 可访问性：表格/分栏网格选择器支持键盘导航与焦点归还，点选目标提升到 24×24；
    toast live region 常驻；色域补 `role`；斜杠面板补 `aria-activedescendant`。
  - 样式：新增打印样式（白底黑字、隐藏语言角标）；深色主题补 `color-scheme`；
    muted / accent / placeholder 调整到 WCAG AA 对比度。
  - CI 增加 Node 20.19 矩阵，覆盖 CJS `require(esm)` 的运行时行为。
- 4b49fa8: - Markdown：下划线强调改为 run 级配对，词内与未配对的下划线保持字面，不再拼出
  畸形标签；`_a__` 按 CommonMark 把剩余定界符留在标签外。
  - 图片上传：粘贴图片会替换选中文字；代码块内粘贴 / 拖入图片落到代码块之后，
    不再把代码块劈成两半。
  - 表格行：拖拽期间被拖行被删除时放弃提交，不再把行高写到顶替上来的下一行。
  - 浏览器工具：`loadImage` / `dataUrlUpload` 在服务端返回明确错误，而不是
    `ReferenceError`。
  - 源码模式：输入法组字期间不再把拼音中间态写进文档或 emit 给宿主。
  - 两向绑定：宿主重新水合 `modelValue` 时保留光标位置，不再跳到文末。
  - 只读：切只读时收起斜杠面板；AI 结果面板层级降到菜单之下，右键菜单可正常置顶。
  - 多实例：`UePrompt` 的 input id 改为模块级计数，同页两个编辑器不再冲突。
  - 裁切器：右键预取 chunk 失败不再产生未处理的 rejection。
- 3df8478: - Markdown：代码段外层的 link / 强调 mark、块级图片外层的 link 都能往返，
  不再被序列化器丢弃。
  - 工具栏颜色块改为跟随光标处的文字颜色，不再显示「上次使用的颜色」。
  - `insertColumns` 在只读编辑器上返回 `false`，与 `uploadImages` 一致。
  - 输入框/按钮边框新增 `--ue-border-strong` token，达到 WCAG 1.4.11 的 3:1。
- Updated dependencies [d41c99f]
- Updated dependencies [d56c7f2]
- Updated dependencies [8d63132]
- Updated dependencies [0277c9f]
- Updated dependencies [4b49fa8]
- Updated dependencies [3df8478]
  - @ultra-editor/core@1.2.1

## 1.2.0

### Minor Changes

- 8488fc4: 代码块语言选择器补上 TOML 和 HTML

  选择器的列表来自 `lowlight.listLanguages()`,而它返回的是注册的语法**名**。
  highlight.js 把 TOML 归在 `ini` 下、HTML 归在 `xml` 下,两者都只是别名,于是这两个
  语言从来没能出现在下拉里 —— 尽管 `highlight('toml', …)` 本身完全正常。净效果是
  写 TOML 的人只能把自己的块标成「INI」,写 HTML 的人只能标成「XML」。

  现在按别名单独列出,以「该语法确实注册了」为前提:宿主自带语言集时,不会被塞进一个
  点了也画不出高亮的选项。

  高亮结果与 `ini` / `xml` 完全一致 —— 同一份语法,区别只在 `language` 属性和显示
  标签,以及 Markdown 围栏的信息串是 `toml` 还是 `ini`。这正是作者的本意,应当保留。

- 4766855: 取色器自绘自定义颜色，代码块语言写入 `pre[data-language]`，修掉 Markdown 源码往返多出来的空行。

  **取色器**：自定义颜色原先是一个 `<input type="color">`，色块由浏览器绘制，点开弹出的是浏览器自己的取色面板（直角、系统数字框、系统吸管），和编辑器的设计语言完全两套，且无法改写样式。现在色板 24 色不变，操作条上多一个「自定义」，点开才展开饱和度区、色相条与 hex 输入框，面板默认尺寸不变。拖拽只改草稿，「应用」才写回文档 —— 一次拖拽几十个事件，逐个写会把 undo 栈埋掉。表格右键菜单的底色面板用的是同一个组件，一并受益。core 新增 `hexToHsv` / `hsvToHex` / `normalizeHex` 三个导出。

  **代码块语言**：上游只把语言记在 `<code>` 的 `class` 上，而 `class` 是 HTML 清洗的第一个牺牲品，保存一趟回来语言就没了。现在同时写到 `<pre data-language="…">`，解析时优先读它，读不到再退回 `language-` class —— 旧文档、Markdown 围栏产出的 HTML、外部粘贴的内容都照旧识别。

  **源码模式空行**：四处独立的原因。① 退出源码模式时的空操作守卫比较的是两种 HTML 方言（`markdownToHTML` 写 `<li>文本</li>`，ProseMirror 写 `<li><p>文本</p></li>`），含列表或表格的文档永不相等，于是没改动也照样回写一次，凭空占掉一格 undo；改为在 Markdown 上比较。② 连续两个硬换行时，第二个写出的是一行只有 `  ` 标记的行，而空行正是 Markdown 结束段落的方式，读回来一个段落被劈成两个；无处可断的硬换行现在直接丢弃。③ 列表项里的第二个块，读回来时那个空行被当成列表结束，续段变成顶层段落并把列表劈成两截，`- 一\n\n  续段\n- 二` 往返一次就成了 `- 一\n\n续段\n\n- 二`；空行后跟缩进行现在正确识别为松散列表项的内部分隔。④ 标题和表格单元格在 Markdown 里都只有一行可用，硬换行原样写出会让标题后半截掉成段落、单元格里留下一段空隙，现在连同 `  ` 标记一起折成一个空格。

- bb15507: 新增 Markdown 编辑能力：双向转换、粘贴自动识别、Vue 源码模式。

  - `docToMarkdown(doc)` 与 `markdownToHTML(md)` —— 针对本编辑器 schema 手写的双向转换，不引第三方 Markdown 依赖（`prosemirror-markdown` 认不得表格、图注和分栏）。覆盖标题、段落、加粗 / 斜体 / 删除线 / 行内代码 / 链接、有序与无序列表（含嵌套）、引用、围栏代码块（带语言）、分割线、图片、GFM 表格与硬换行；Markdown 表达不了的（下划线、文字颜色、分栏）降级为纯文本而不是丢失。整套转换约 3.3 KB（gzip）。
  - `MarkdownPaste` 扩展：粘贴纯文本时，只有在内容**明确**是 Markdown（`looksLikeMarkdown`：一个块级语法即可，行内语法需两种以上）才转成富文本。剪贴板带 `text/html` 时让位给 ProseMirror 自己的解析器；代码块内粘贴保持原样。可通过 `markdownPaste` getter 运行时开关，或 `features.markdown: false` 整个摘掉。
  - Vue 组件新增 Markdown 源码模式：工具栏切换后编辑区换成 textarea，退出时套用回文档。源码模式下 textarea 是唯一事实来源（不反向重排作者正在敲的字），编辑内容按 `debounce`（默认 300ms）同步进文档，`v-model` 全程可信；未退出就卸载也会先落盘。
  - Vue 组件新增 `getMarkdown()` / `setMarkdown()`，以及 `markdown` prop（默认开）。
  - 解析器把源码里的裸 HTML 转义而非放行，`javascript:` 链接与非图片 `data:` URL 一律拒绝 —— 从剪贴板来的 Markdown 是不可信输入。
  - 新增文案 `toolbar.markdown` / `markdown.exit` / `markdown.placeholder`（`zhCN` 与 `en`）。

### Patch Changes

- 9e4a175: 修复 AI 面板与浮层的定位问题。

  - AI 面板按实测尺寸重新夹取，并用 `ResizeObserver` 跟随内容增长；此前按 240px 的假想高度一次性定位，transform 结果较长时底部「接受 / 停止 / 重试」落到视口外且无法滚动到。面板同时加 `max-height` 并让正文区域参与 flex 收缩。
  - 选区气泡在页面滚动或窗口缩放后重新锚定，不再停在旧的视口坐标。
  - `useFloating` 的滚动关闭忽略浮层自身及 flyout 内部的滚动，小视口下表格菜单不再一滚就关。
  - 气泡按钮补上 `is-active` 样式，加粗/斜体/行内代码的激活态可见。

- 3d9060e: 修复 AI 面板重开与重试时旧生成未被中止的问题，并补齐全量单元测试。

  **修复**

  - 在一次生成尚未结束时再次发起（`start` / `submit`），旧的 `AIRun` 会被直接丢弃而不中止：它的流继续拉取、继续计费，`onChunk` 也继续往共享面板状态里写，`stop()` 之后只能中止最新的那一次。`useAi` 内部改为统一走 `abandon()`——换掉一次生成之前必定先 `abort()`。`transform` 模式下编辑器不上锁、气泡菜单仍然可用，从 UI 上就能触发。
  - 「重试」会让面板停在「已完成」，而新的生成还在流式写入：`retry()` 先 `abort()` 再同步 `execute()`，但中止要到下一个微任务才落地，于是那次已经作废的生成的 `onAbort` 反而把 `phase` 又改回了 `done`——用户会在还在生成时看到接受 / 丢弃按钮。作废的生成现在带世代号，落后的回调不再写入当前状态。

  **内部**

  - `createUltraKit` 的 `upload.fetchImage` 没有任何扩展会读取：重新编码已有图片属于外壳的职责，旋转与裁切直接调用 `upload.fetchImage`。`UltraEditor` 不再把它透传进 kit。

- 13dc214: 修复 AI 生成的三处状态残留。

  - 在空标题、空代码块里触发 `/write` 时，撤销或丢弃后会按原块类型重建；此前一律恢复成空段落，文档结构被悄悄改写。
  - 幽灵补全在流中途失败时清掉已显示的半截建议；此前残留的灰字仍可被 Tab 插入正文。
  - 已有 insert 结果时再次发起生成，先丢弃旧区域，新内容写在当前选区，而不是上一次的生成位置。

- 01cb5ff: 修复选区气泡菜单跑到视口外点不到

  气泡的定位只夹了下界:`left: Math.max(12, 中点)`、`top: Math.max(12, 顶部 - 12)`,
  再靠 `translate(-50%, -100%)` 把自己挪到选区上方居中。夹的是**变换之前**的那个点,
  所以变换之后的实际盒子照样可以落在视口外,而且垂直方向上夹了等于没夹——把 top 夹到
  不小于 12 之后,元素又被整体抬高自身高度,结果反而更靠上。

  两个实测后果(360×640、英文界面,气泡宽 242px):

  - 选中视口顶部那一行时,气泡 `top: -26`、高 38 —— 超过一半在屏幕外,加粗、AI 入口
    全都点不到。
  - 选中靠右的表格单元格时,气泡右边超出视口 15px。

  改成量出气泡实际尺寸后再定位:默认放在选区上方,上方放不下就翻到下方(单纯往下夹
  只会把气泡压在它所属的那段文字上),水平方向按实际宽度居中后夹进视口,`transform`
  一并去掉——位置现在就是最终位置。尺寸必须实测:英文比中文宽,接上 AI Provider 又
  更宽,而那正是它开始溢出的时候。

  顺带把 `clampToViewport` 改成两端都夹。此前只夹远端,而居中的调用方(气泡要减去自身
  一半宽度)完全可能递进来负坐标。

  气泡里的 AI 任务列表同样如此:它以 `top: calc(100% + 6px)` 绝对定位挂在气泡下方,
  从不看视口。九个任务约 310px 高,在 360×640 里选中文档下半部分的文字时,列表底部
  落到 888px、超出视口 248px,「自定义指令」在内的后几项直接够不到——而气泡是
  `position: fixed`,滚页面也救不回来。现在下方放不下就朝上展开。

- fcc37f1: 代码块语言选择开箱可用，语言目录改为按需加载。

  - `@ultra-editor/vue` 此前从不注册任何 lowlight 语言：代码块语言下拉只有「纯文本」，且**完全没有语法高亮**。现在不传 `lowlight` 时会在挂载后把 lowlight 的 common 语言集作为独立异步 chunk 拉进来（gzip ~43 KB，不进主包），并重绘已经画在屏幕上的代码块。传 `lowlight` 则完全以宿主为准，不发起任何加载。
  - 新增 `loadCommonLanguages(lowlight)` 与 `refreshCodeHighlighting(editor)` 两个导出，自己组装扩展的宿主可以复用同一套按需加载逻辑。
  - 语言列表改为打开菜单时才构建：此前每个代码块在 node view 创建时就生成 38 个按钮，长文档全额付费；且构造之后注册的语言永远进不了列表。

- 63110c6: 修复裁剪预览在窗口或布局尺寸变化后不再适配舞台的问题（导出像素不受影响）。
- d629702: 修复裁切框在图片旋转或翻转后往错误方向拖动。

  裁切框排布在**被预览 `transform` 旋转的容器内部**,所以它的 `left` / `top` 走的是图片自身的坐标轴,而鼠标走的是屏幕坐标轴。此前拖拽把屏幕增量直接当图片增量用,两个坐标系差了一个变换:图片旋转 90° 后向右拖,框会沿着画面往下走;翻转后方向则是镜像的。旋转之后再调裁切框是这个对话框里最自然的操作,等于该场景下功能不可用。

  指针增量现在先变换回图片坐标系再套用。角度只可能是直角,所以用一张查表而不是三角函数 —— 结果精确,不会出现 `Math.cos(Math.PI / 2)` 那样的 6.1e-17。手柄不需要重新映射:每个手柄跟着框一起旋转,增量修正后它自然跟着指针走。

- d929232: 修复对话框打开时焦点落在关闭按钮上，导致链接等输入流程键盘不可用

  `UeDialog` 开场把焦点交给 `focusables()[0]`,而关闭按钮在 `<header>` 里、DOM 顺序上永远排在插槽内容前面,于是每个对话框都以焦点停在自己的关闭控件上打开。实际后果不是"少一次点击":点「链接」→ 打字,字全被按钮吞掉,输入框始终是空的;再按回车,激活的是关闭按钮,对话框直接关掉,链接一个都没插进去。整条键盘路径是断的。

  `UePrompt` 本来就在 `nextTick` 里 focus + select 自己的输入框,但子组件 `UeDialog` 的 watcher 注册在父组件之后、回调也就跑在后面,把焦点又抢了回去。现在 `UeDialog` 优先聚焦 `.ue-dialog__body` 内的第一个可聚焦元素,body 里没有可聚焦元素时才退回关闭按钮、再退回面板本身——两边不再互相打架,链接、图片地址、AI 自定义指令三个提示框一起恢复。

  原有的 `selectionStart` / `selectionEnd` 断言证明不了这件事:`select()` 不管有没有焦点都会设选区,所以那条测试在缺陷存在时照样通过。新增的断言直接看 `document.activeElement`。

- 9658e17: 修复挂载时即打开的对话框没有 Esc、焦点陷阱和初始焦点。

  裁切对话框通过 `v-if` 以 `modelValue=true` 创建，`UeDialog` 的 watch 从不触发，导致 Esc 无法关闭、Tab 可以逃出 `aria-modal`、打开时不聚焦内容、关闭后也不恢复焦点。现在挂载时按当前打开态补一次绑定，卸载时同样归还焦点。

- 2358d85: 修复浮层触发器无法收起与链接弹窗校验过严。

  - 网格选择器、颜色面板等浮层不再把触发器的 mousedown 当成外部点击；再次点击触发器可以正常收起（此前先关后开，按钮永远关不掉）。
  - 链接弹窗改用 `isSafeLinkUrl` 校验，接受站内相对路径、`#anchor`、`mailto:` 等文档本身允许的链接，仍拒绝 `javascript:` 等危险协议。

- b0a4767: 修复工具栏网格选择器被编辑器容器裁剪。

  表格/分栏的 6×6 网格面板此前是绝对定位，并被 `.ultra-editor { overflow: hidden }` 裁掉：窄编辑器或工具栏换行后，右侧的 5/6 列格子点不到。面板现在改为视口定位并复用 `useFloating` 的边界夹取与关闭逻辑。

- dc0d09b: 文档改为同时安装 `@ultra-editor/core`。

  README、快速上手和 vue 包 README 中的安装命令原来只写 `pnpm add @ultra-editor/vue`，随后却直接 `import '@ultra-editor/core/styles.css'`（以及 `content.css`、provider 子路径）。pnpm 默认不把传递依赖链接到项目根，按文档操作会在 Vite 解析阶段失败。现在明确要求两个包一起安装。

- 191b1d7: 修复一轮全仓审查发现的问题。

  **Markdown**

  - 相邻的粗体 / 斜体序列化后拼出 `***`，解析器误读成嵌套强调：源码模式一进一出会改格式，甚至凭空多出星号。星号强调改为单趟 delimiter-run 匹配。
  - 表格单元格里直接放图片时整幅丢失；链接 destination 里的反斜杠被吃掉；行内代码两端的空格往返丢失；正文行首 `:---|` 会被误判成表格。序列化与解析两侧已对齐。
  - 支持 setext 标题（`标题\n===` / `---`），不再拆成段落 + 分隔线。
  - 列表内大段连续空行的解析退化为 O(N²)，改为一次消费整段空行。

  **图片与链接**

  - 旋转 / 裁切固定编码为 PNG，12MP 手机照片会膨胀到十几 MB 并撞上 5MB 上传上限；现在 JPEG 源按 JPEG（质量 0.9）重编码，并支持显式指定输出格式与质量。上传文件名跟随实际字节。
  - `transformImage` 的越界 / 零面积裁剪框会被夹取或拒绝，不再静默产出带透明边的坏图。
  - 上传回调返回空串或 `undefined` 时按失败处理并上报，不再插入 `<img src="">` 或静默丢图。
  - `isSafeLinkUrl` 与 Tiptap Link 的默认协议列表对齐（`ftp`、`ftps`、`callto`、`sms`、`cid`、`xmpp`）；`data:` 图片增加长度上限。

  **编辑器行为**

  - 一次 Escape 曾同时关闭菜单并丢弃 AI 生成：浮层统一进入叠放栈，只有栈顶响应。
  - 生成锁定期卸载会丢掉锁前排队的一笔输入；现在用加锁时的文档快照补发。
  - 宿主切换 `editable` 不再能在生成期间重新打开文档。
  - AI 面板关闭时若触发器已被卸载，焦点回退给编辑器。
  - 气泡菜单的 AI 子菜单支持 Escape 关闭；上下都放不下时按空间较大的一侧限高并可滚动。
  - 表格行拖拽：单击不再把自动行高固化成内联值；窗口外松开或失焦后不再残留拖拽。
  - `features` 关闭对应节点时，粘贴 Markdown 不再接管，避免图片 / 表格 / 代码块被静默丢弃。
  - `UeDialog` 不再内置英文 `Close` 默认标签。

  **AI**

  - `collectAI` 与 `runAITask` 对齐：abort 视为结果并保留部分文本。
  - `readSSE` 在 abort 后不再吐出已缓冲的事件。
  - `aiStreamSet` 改为按尾块增量渲染：同一段落内只追加行内内容，段落定型后只重画尾块，逐 chunk 调用不再全量重解析；文档补充合帧用法。

- 538f6e5: 修复全量 Review 的 P1/P2：AI 生成期间外部写入与 v-model 泄漏、源码模式内容丢失、Markdown 强调解析性能与列表/链接往返、上传队列与只读处理、Slash 只读守卫与面板生命周期、表格行高/列宽/复制、IME 与浮层 Esc 仲裁、对话框滚动锁、裁剪旋转与错误态、发布包 engines 与 playground 冒烟。

  另外：源码模式下外部 prop 写入不再回显 `update:modelValue`，宿主不会被自己的值来回触发；`AIPhase` 公开类型新增 `'idle'`，表示尚未发起过 AI 任务。

- 45514b2: 修复斜杠命令面板在视口下方被截断，AI 分组点不到

  面板位置原先按两个写死的尺寸估算来夹:`Math.min(rect.left, innerWidth - 280)` 和 `Math.min(rect.bottom + 6, innerHeight - 320)`。但面板高度是随内容变的——接了 AI Provider 之后是 12 个条目加 3 个分组标题,实测 478px,那个 320 的估值根本夹不住。861px 高的窗口里在文档下半部分敲 `/`,面板底部落在 945px,**超出视口 84px**,「续写」「AI 写一段」既点不到也滚不到。

  改成面板自己测量后再夹:`useFloating` 里那段夹取逻辑抽成 `clampToViewport(anchor, rect)`,`UeSlashMenu` 渲染后量一次自己的实际尺寸再定位,`UltraEditor` 只负责给光标锚点。因为是实测,输入关键词把列表筛短之后面板还会跟着回到光标附近——写死的常量做不到这件事。

  同一段夹取逻辑此前在 `useFloating` 和 `UltraEditor` 里各有一份且互不一致,现在只剩一份。

- f8ea9d0: 修复 Markdown 源码模式绕过只读并丢失退出入口。

  宿主把 `editable` 切为 `false` 时，`UltraEditor` 现在先应用 textarea 里的 Markdown 并退出源码模式，再切换只读。此前 textarea 仍可输入并通过 `setContent` 改写文档，同时工具栏（唯一「退出源码」按钮）随 `editable` 卸载，用户被困在只读 textarea 中。textarea 也补了 `readonly` 兜底。

- 8cda582: 修复退出 Markdown 源码模式后,滞留的防抖回写把新编辑覆盖掉。

  源码模式下每次输入都会排一个防抖的「把 Markdown 套用回文档」定时器。卸载时会取消它，但**退出源码模式时不会**。于是在防抖窗口内点「退出 Markdown 源码」、再回到编辑器继续写，那个定时器随后触发，用 textarea 里的旧内容覆盖文档 —— 退出之后写的全部丢失。

  窗口长度是 `debounce || 300` 毫秒；宿主把 `debounce` 调大（例如 1000）时窗口同步变长，很容易踩到。退出路径本来就会显式套用一次 textarea 内容，那个待触发的定时器没有任何存在必要，现在退出时一并取消。

- d80c8cb: 修复结构性残余与 P3 边界问题。

  - Markdown：跨层列表按源顺序归属（空行后回到外层、不同 bullet/有序分隔符拆列表、同层混合列表），裸 `-`/`*`/`1.` 不再打断段落，正文 HTML 实体解码且字面实体文本可稳定往返，链接文本边缘空格保留在链接内；同时消除空行列表归属的二次复杂度。
  - Slash：外部点击/滚动关闭面板时真正退出建议（新增 `dismissSlash(editor)` 导出），不删除用户已输入的查询文本。core kit 的 AI 斜杠组现在同时要求 `provider` 与 `onAI`；只传 provider 时 AI 组不再显示（宿主可用 `hasAI` 覆盖）。
  - AI：宿主 handler 抛错不再改变 provider 的结果语义（onAbort 单次、done 不被破坏）；`promptFor` 的原型链键回退 `custom`；`assertOk`/错误体读取支持 AbortSignal。**OpenAI provider 未显式设置 `temperature` 时不再发送该字段**（此前默认 0.7），需要固定温度请显式传入。
  - GhostText：只读时清除排队、在途与已显示的建议；旧请求的迟到错误不再清掉新建议。
  - 表格：命名深色填充在浏览器中派生对比色；表头兜底文字色改为 sanitizer 可保留的 `#1c1b1f`；行高拖拽只响应左键。
  - 浮层：表格底色行可二次点击收起；GridPicker Teleport 到 body；选区块完全出视口时隐藏气泡；AI 面板随窗口 resize 重新定位。
  - 上传 / kit：动态 `maxSize`/`concurrency` getter 在上传前解析并兜底，上传返回 URL 与旋转/裁切结果写入前经过图片白名单；`fetchImage` 标记 `@deprecated`（`createUltraKit` 不读取），1.x 内保持类型兼容。
  - 代码块：语言 chunk 加载失败给出提示与重试入口，状态按 lowlight 实例隔离。
  - 工具栏：取色面板关闭归还焦点、色相轨 ↑/↓ 不滚页、斜杠高亮滚入可视区。
  - 文档 / 样式：修正 `fetchImage` 凭据、主题 rgb 示例、highlight.js 依赖与 slash 默认行为说明；reduced-motion 覆盖 AI spinner；移除死规则。

- f76519e: 修复文字颜色面板里的清除按钮写着「清除底色」

  工具栏的颜色面板直接借用了表格菜单的文案键 `table.clearColor`,于是「文字颜色」
  面板里那颗按钮写的是「清除底色」——英文更直白,`Text color` 面板里写着
  `Clear background`。两个面板改的根本不是同一件事:一个改文字颜色,一个改单元格
  背景色。

  新增 `toolbar.clearColor`(清除颜色 / Clear color)给文字颜色面板用,表格菜单继续
  用 `table.clearColor`。

- 217c636: 修复 `pnpm watch` 不产出类型声明。

  `vite build --watch` 会清空 `outDir`，把上一次构建写下的 `.d.ts` 一起删掉，而类型生成不在 watch 链路里。现在 watch 模式保留 `dist`，并由 `scripts/watch.mjs` 同时启动 Vite 与 `tsc` / `vue-tsc` 的监听，跨仓联调改公开类型后消费者能立即看到新签名。`pnpm build` 仍然从干净的 `dist` 开始。

- 0a2eb04: 优化输入时的每次事务开销：字数统计不再全文跑正则，气泡菜单不再重复测量。

  `@tiptap/vue-3` 把编辑器 state 包成响应式 ref，**每个事务都会重新发布**——包括纯光标移动。于是状态栏的字数统计每次都重跑一遍：`getText()` 拿到全文后，`replace(/\s/g)` 复制一份文档、`match(/[一-龥]/g)` 生成一个「每个汉字一个字符串」的数组、再 `replace` + `match` 一次。157 KB 文档上实测单次 3.0 ms，方向键移动光标也照付。现在按文档对象缓存（光标移动直接复用上次结果），统计本身也改成按 char code 的单趟扫描，实测 0.43 ms，快 7 倍。空白字符集与单词字符集已对 BMP 全部 65536 个码位逐一比对过，与原正则完全等价——包括扩展区汉字仍不计入这一既有行为。

  气泡菜单同时监听了 `transaction` 和 `selectionUpdate`。Tiptap 对同一次 dispatch 先发前者、紧接着发后者，所以选区一动 `update()` 就跑两遍，每遍两次 `coordsAtPos`——而 `coordsAtPos` 会强制同步布局。只留 `transaction` 即可，它是前者的严格超集。

  Markdown 序列化里代码块的围栏计算把 `node.textContent` 当循环条件用，而它是每次访问都从子节点重建字符串的 getter，一个代码块要重建 2~3 次。改为只读一次。

- Updated dependencies [9e4a175]
- Updated dependencies [3d9060e]
- Updated dependencies [13dc214]
- Updated dependencies [8488fc4]
- Updated dependencies [8488fc4]
- Updated dependencies [fcc37f1]
- Updated dependencies [00d1311]
- Updated dependencies [70ba1cf]
- Updated dependencies [4766855]
- Updated dependencies [365d0f5]
- Updated dependencies [1dc75ce]
- Updated dependencies [b0a4767]
- Updated dependencies [966927a]
- Updated dependencies [0fd64ba]
- Updated dependencies [2468a95]
- Updated dependencies [9ad483a]
- Updated dependencies [d2f6227]
- Updated dependencies [bf334a4]
- Updated dependencies [23b32c6]
- Updated dependencies [5aa907b]
- Updated dependencies [cc38dc0]
- Updated dependencies [a7331df]
- Updated dependencies [4c38331]
- Updated dependencies [bb15507]
- Updated dependencies [191b1d7]
- Updated dependencies [538f6e5]
- Updated dependencies [dcc209c]
- Updated dependencies [73e5bef]
- Updated dependencies [d80c8cb]
- Updated dependencies [7bbb29c]
- Updated dependencies [b9a9a1e]
- Updated dependencies [f76519e]
- Updated dependencies [44e3ec0]
- Updated dependencies [217c636]
- Updated dependencies [0a2eb04]
  - @ultra-editor/core@1.2.0

## 1.1.0

### Minor Changes

- 7e90cac: 代码块补齐语言选择与复制，修复表格右键菜单的滚动条与二级色板，并对齐图片的八个缩放锚点。

  **新增**

  - 代码块现在带一条编辑态工具条：左侧语言选择器（列表取自宿主传入的 lowlight 实例），右侧复制按钮。语言写在 CodeBlock 原有的 `language` 属性上，序列化仍是 `<pre><code class="language-x">`，导出的 HTML 与只读渲染不受影响；工具条本身是 node view，不会进入产物。无 `navigator.clipboard`（非安全上下文）时不渲染复制按钮，只读时语言选择器禁用。
  - 工具条由 core 以纯 DOM node view 绘制，React / Svelte 适配器无需自备实现。

  **修复**

  - 表格右键菜单会同时出现横竖两条滚动条：内容高度只比 `max-height` 多出 10px，而 `overflow-y: auto` 会让水平轴一并变成可滚动。菜单不再在水平方向滚动，垂直空间也放宽到不再需要滚动。
  - 「单元格底色」的色板绝对定位在菜单内部，而菜单是滚动容器，二级面板只会被裁切、无法展开。色板改为 Teleport 到 `<body>` 的浮层，从菜单右侧展开；同一个面板也供工具栏的文字颜色使用。
  - 「单元格底色」此前是 `div`，方向键漫游焦点走不到它；现在是真正的菜单项，`→` / `Enter` 展开，`Esc` 收回。
  - 图片的八个缩放锚点中下方三个偏低、左右两个偏离中点：锚点贴着 resize wrapper 的边缘，而行内 `<img>` 会在下方留出基线间隙（200px 的图，wrapper 高 208px）。

  **i18n**

  - 新增 `codeBlock.language` / `codeBlock.plain` / `codeBlock.copy` / `codeBlock.copied`（`zhCN` 与 `en`）。

- b156fa9: 修复流式生成、代码块开关与图片抓取安全，并补齐浮层的键盘可访问性。

  **修复**

  - AI 流式区域在生成结束后遇到外来事务（例如点击移动光标）时会丢掉 `consumedEmptyBlock` 记账，导致 `/write` 的丢弃 / 撤销吞掉用户原本所在的空段落。
  - `features.codeBlock: false` 此前无法真正关闭代码块，只会退化成无语法高亮的普通代码块；现在彻底移除。
  - 选区气泡菜单展开 AI 子菜单后，在别处点击会让气泡残留在屏幕上；现加入外部点击关闭。
  - SSE 解析：当服务端在最后一个 `data:` 之后不带空行就关闭连接时（vLLM / Ollama / 自建代理常见），最后一个 delta 会被丢弃；现在流结束时 flush 补齐。
  - 图片上传在编辑器已销毁后仍向 view dispatch 会抛错；现加入 `isDestroyed` 守卫。
  - `useToasts` 的自动消失定时器与 `UeCropper` 拖拽的 document 监听在卸载时未清理；现随作用域销毁一并清理。

  **安全**

  - 默认图片抓取（裁切 / 旋转所用的 `defaultImageFetcher` 与 `UeCropper`）改用 `credentials: 'same-origin'`，不再对文档内可控的 URL 发送带 Cookie 的跨域请求。需要携带凭据的宿主通过注入 `fetchImage` 显式开启。

  **可访问性**

  - 模态对话框（含图片裁切）加入焦点陷阱、打开时聚焦、关闭时归还焦点，并补上 `aria-labelledby`。
  - 图片 / 表格右键菜单支持 ↑ / ↓ / Home / End 键盘导航，打开时聚焦首项、关闭时归还焦点。
  - AI 面板在生成中 / 完成 / 出错态支持 Esc 关闭。

  **其他**

  - 移除 10 个从未使用的 i18n key（`ai.tone.*`、`toolbar.highlight`、`toolbar.taskList`、`slash.placeholder`、`ai.aborted`、`common.close`）。如果你曾通过 `messages` 覆盖过这些键，请一并删除。
  - 修正 `link.invalid` 文案：此前声称"仅支持 http/https"，实际也允许 mailto / tel 与相对链接。

### Patch Changes

- Updated dependencies [7e90cac]
- Updated dependencies [b156fa9]
  - @ultra-editor/core@1.1.0

## 1.0.0

AI Native 编辑器 SDK 首个正式版本。

- **AI Native**：斜杠命令面板、选区 AI 气泡菜单、文档内流式生成（可中断 / 重试 / 丢弃）、Tab 接受的幽灵文本补全。通过 `AIProvider` 接口注入，不绑定任何厂商；附赠 OpenAI 兼容与 Anthropic 适配器。
- **接受一次 AI 生成 = 一步撤销**：流式写入不进历史栈，接受时才作为一个普通编辑重放，丢弃则不留痕迹。
- **零 UI 依赖**：移除 Element Plus 与 vue-advanced-cropper，自建对话框 / toast / 取色器 / 画布裁切器。
- **上传解耦**：`UploadHandler` 注入，SDK 内不含任何 HTTP 客户端、URL 或鉴权逻辑。
- **`--ue-*` 样式变量体系**：全部带兜底值，覆盖即换肤，内置深浅色主题。编辑态与阅读态共用一份 `content.css`。
- 编辑器能力：图片（旋转 / 裁切 / 8 锚点缩放 / 对齐 / 图注 / 粘贴与拖拽上传）、1-5 栏卡片、可拖拽行高列宽与单元格底色的表格、代码高亮、字数统计、中英文 i18n、只读模式、SSR guard。

### Dependencies

- 依赖 `@ultra-editor/core@1.0.0`
