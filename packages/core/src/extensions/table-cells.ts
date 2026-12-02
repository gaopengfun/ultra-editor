import { TableCell, TableHeader } from '@tiptap/extension-table';
import { readableInk } from '../utils/color';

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
        // 不可测填充（transparent、命名色、CSS 变量）不派生颜色——猜白色正是
        // 导入单元格变透明的原因。但表头默认就是白字，没有兜底就会白底白字，
        // 所以表头额外给一个主题文字色；它会在后端被 sanitizer 丢弃，阅读页
        // 回退到默认表头样式，仍然可读。
        const color = ink ?? fallbackInk;
        return color
          ? { style: `background-color: ${background}; color: ${color}` }
          : { style: `background-color: ${background}` };
      }
    }
  };
}

export const ColorTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute('var(--ue-text)') };
  }
});

export const ColorTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute() };
  }
});
