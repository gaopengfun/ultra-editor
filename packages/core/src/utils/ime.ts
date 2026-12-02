/**
 * 这一击是不是输入法组字的一部分。
 *
 * 组字期间按 Enter 是在选词、按 Escape 是在取消候选，都还没轮到组件把它当成
 * 确认或关闭；此时 v-model 也还没拿到新值，贸然确认会提交上一次（或空的）
 * 文本。多数浏览器报 `isComposing`，Safari 与部分 Android 输入法在 keydown
 * 里仍报 false，只剩遗留的 keyCode 229 能认出来，所以两个信号缺一不可。
 */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
