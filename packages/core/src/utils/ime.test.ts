import { describe, expect, it } from 'vitest';
import { isImeComposing } from './ime';

// jsdom 接受 `keyCode`，但 `KeyboardEventInit` 的类型里没有这个已废弃字段。
const keyboard = (init: KeyboardEventInit & { keyCode?: number }) =>
  new KeyboardEvent('keydown', init);

describe('isImeComposing', () => {
  it('reports a keystroke raised mid-composition as composing', () => {
    expect(isImeComposing(keyboard({ key: 'Enter', isComposing: true }))).toBe(true);
  });

  // Safari 与部分 Android 输入法在 keydown 时仍把 `isComposing` 报成 false，
  // 只有遗留的 keyCode 229 能认出这一击属于输入法。少一半判断就等于没防护。
  it('falls back to the legacy keyCode 229 some IMEs report instead', () => {
    expect(isImeComposing(keyboard({ key: 'Enter', keyCode: 229 }))).toBe(true);
  });

  it('leaves an ordinary keystroke alone', () => {
    expect(isImeComposing(keyboard({ key: 'Enter' }))).toBe(false);
    expect(isImeComposing(keyboard({ key: 'Escape', keyCode: 27 }))).toBe(false);
  });
});
