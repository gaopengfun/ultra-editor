import { TableCell, TableHeader } from '@tiptap/extension-table';
import { readableInk } from '../utils/color';

/**
 * 表头兜底文字色。必须是 sanitizer 认得的字面色值：`var(--ue-text)` 保存时会被
 * 后端丢弃，留下会被保留的 rgba 背景和白字，阅读页白字压浅底不可读。
 *
 * 取亮色主题 `--ue-text` 的取值。代价要如实记下：编辑器暗色主题下，透明或
 * 其它不可测填充的表头会得到 `#1c1b1f`，与画布 `#16151a` 接近、几乎不可见；
 * 这是 sanitizer 只接受 hex/rgb、字面量无法跟随主题导致的。若后端放宽为允许
 * `var()` / `light-dark()` 等自适应写法，应换回主题色。
 */
const HEADER_FALLBACK_INK = '#1c1b1f';

/**
 * Background colour on cells, serialised as inline style so it survives into
 * plain HTML. The text colour is derived, not stored — a user who picks a dark
 * fill should not also have to pick white text.
 */
function backgroundAttribute(fallbackInk?: string) {
  return {
    backgroundColor: {
      default: null as string | null,
      parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
      renderHTML: (attributes: Record<string, unknown>) => {
        const background = attributes.backgroundColor as string | null;
        if (!background) return {};
        const ink = readableInk(background);
        // 不可测填充（transparent、半透明色、CSS 变量）不派生颜色——猜白色正是
        // 导入单元格变透明的原因。但表头默认就是白字，没有兜底就会白底白字，
        // 所以表头额外给一个兜底文字色；它必须是 sanitizer 能保留的具体色值，
        // 否则和背景一起丢失后，阅读页又会回退成白字。
        const color = ink ?? fallbackInk;
        return color
          ? { style: `background-color: ${background}; color: ${color}` }
          : { style: `background-color: ${background}` };
      }
    }
  };
}

export const ColorTableHeader = /*#__PURE__*/ TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute(HEADER_FALLBACK_INK) };
  }
});

export const ColorTableCell = /*#__PURE__*/ TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute() };
  }
});
