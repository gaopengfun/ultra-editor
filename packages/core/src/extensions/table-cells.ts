import { TableCell, TableHeader } from '@tiptap/extension-table';
import { readableInk } from '../utils/color';

/**
 * Background colour on cells, serialised as inline style so it survives into
 * plain HTML. The text colour is derived, not stored — a user who picks a dark
 * fill should not also have to pick white text.
 */
function backgroundAttribute() {
  return {
    backgroundColor: {
      default: null as string | null,
      parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
      renderHTML: (attributes: Record<string, unknown>) => {
        const background = attributes.backgroundColor as string | null;
        if (!background) return {};
        const ink = readableInk(background);
        // An unmeasurable fill (transparent, a named colour, a CSS variable) gets
        // no derived colour: guessing white is what made imported cells vanish.
        return ink
          ? { style: `background-color: ${background}; color: ${ink}` }
          : { style: `background-color: ${background}` };
      }
    }
  };
}

export const ColorTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute() };
  }
});

export const ColorTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundAttribute() };
  }
});
