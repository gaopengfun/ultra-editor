import { afterEach, describe, expect, it } from 'vitest';
import { lockScroll, unlockScroll } from './useScrollLock';

afterEach(() => {
  document.body.style.overflow = '';
});

describe('useScrollLock', () => {
  it('locks body scrolling on the first lock and clears it on the last unlock', () => {
    lockScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockScroll();
    expect(document.body.style.overflow).toBe('');
  });

  // 宿主页面自己设过 overflow 时，恢复原值而不是清空。
  it('restores the overflow value the page had before locking', () => {
    document.body.style.overflow = 'scroll';

    lockScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockScroll();
    expect(document.body.style.overflow).toBe('scroll');
  });

  it('keeps the body locked until the last nested lock is released', () => {
    lockScroll();
    lockScroll();

    unlockScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockScroll();
    expect(document.body.style.overflow).toBe('');
  });

  // 重复释放不能让计数变成负数，把下一次打开也吞掉。
  it('ignores an unlock when nothing is locked', () => {
    unlockScroll();
    expect(document.body.style.overflow).toBe('');

    lockScroll();
    expect(document.body.style.overflow).toBe('hidden');
    unlockScroll();
  });
});
