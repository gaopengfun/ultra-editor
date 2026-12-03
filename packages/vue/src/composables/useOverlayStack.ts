/**
 * 浮层的叠放顺序，只用来裁决「这一击 Escape 归谁」。
 *
 * 对话框和 AI 面板都监听 window 的 keydown：没有仲裁时一次 Escape 会让两边
 * 同时响应，关掉对话框的同时把底下跑着的 AI 生成一起丢弃。后打开的浮层压在
 * 栈顶，只有栈顶响应关闭键；它下去之后，Escape 自然回到下面那层。
 *
 * 状态放在模块级：叠放是页面的全局事实，每个组件实例看到的必须是同一份。
 */
const stack: string[] = [];

/** 打开一个浮层。重复 push 只占一个位置，避免一次 pop 之后它仍被当成顶层。 */
export function push(id: string): void {
  const index = stack.lastIndexOf(id);
  if (index !== -1) stack.splice(index, 1);
  stack.push(id);
}

/** 关掉一个浮层。不在栈里（重复关闭、卸载时兜底）就什么也不做。 */
export function pop(id: string): void {
  const index = stack.lastIndexOf(id);
  if (index !== -1) stack.splice(index, 1);
}

/** 这个浮层是不是当前最上面那个。 */
export function isTop(id: string): boolean {
  return stack[stack.length - 1] === id;
}
