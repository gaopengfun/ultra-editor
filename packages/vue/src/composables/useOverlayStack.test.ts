import { afterEach, describe, expect, it } from 'vitest';
import { isTop, pop, push } from './useOverlayStack';

const IDS = ['a', 'b', 'c'];

afterEach(() => {
  IDS.forEach(pop);
});

describe('useOverlayStack', () => {
  it('has no top while nothing is open', () => {
    expect(isTop('a')).toBe(false);
  });

  it('treats the most recently pushed overlay as the top', () => {
    push('a');
    push('b');

    expect(isTop('a')).toBe(false);
    expect(isTop('b')).toBe(true);
  });

  it('hands the top back to the overlay underneath when the top one closes', () => {
    push('a');
    push('b');
    pop('b');

    expect(isTop('a')).toBe(true);
  });

  it('keeps the top when an overlay below it closes', () => {
    push('a');
    push('b');
    pop('a');

    expect(isTop('b')).toBe(true);
  });

  it('ignores a pop for an overlay that is not open', () => {
    push('a');
    pop('b');
    pop('a');
    pop('a');

    expect(isTop('a')).toBe(false);
  });

  // 打开动作可能因 watcher 与挂载钩子重叠而重复触发；同一个浮层占两格会让
  // 它 pop 一次后仍被当成顶层。
  it('does not let an overlay hold two slots when opened twice', () => {
    push('a');
    push('a');
    pop('a');

    expect(isTop('a')).toBe(false);
  });
});
