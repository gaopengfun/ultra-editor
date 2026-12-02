/**
 * 模态对话框的整页滚动锁。
 *
 * 对话框声明了 `aria-modal="true"`，但浏览器不会因此阻止背景页面滚动：滚轮
 * 和触摸会穿透（或在面板滚到底后）把后面的正文一起滚走。打开时锁住 `body`
 * 的 overflow。
 *
 * 用计数而不是布尔值：同一页面可能叠着两层对话框（从提示框里再弹确认框），
 * 关掉上面那个时下面那个还开着，背景必须继续锁着。第一个锁进来时记下原始
 * overflow，最后一个离开时才恢复——恢复原值而非一律清空，宿主页面自己设过
 * 的 overflow 不会被抹掉。
 *
 * 计数放模块级：滚动锁是页面级资源，所有实例必须看到同一份。
 */
let count = 0;
let previousOverflow = '';

export function lockScroll(): void {
  if (count === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  count += 1;
}

export function unlockScroll(): void {
  // 卸载与关闭两条路径理论上已配对，这里仍兜底：多出来的一次释放不能把计数
  // 减成负数，否则下一次打开的锁会以为自己不是第一个。
  if (count === 0) return;
  count -= 1;
  if (count === 0) {
    document.body.style.overflow = previousOverflow;
  }
}
