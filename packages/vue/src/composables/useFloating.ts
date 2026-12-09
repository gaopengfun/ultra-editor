import { nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { isTop, pop, push } from './useOverlayStack';

export interface FloatingAnchor {
  x: number;
  y: number;
}

/**
 * Nudge a measured box back inside the viewport.
 *
 * Takes the box's real size rather than an assumed one: surfaces here grow with
 * their contents — the slash palette gains a whole group when an AI provider is
 * wired up — so a constant guessed at the call site is wrong for half the states
 * the surface can be in, and wrong silently.
 */
export function clampToViewport(
  anchor: FloatingAnchor,
  rect: { width: number; height: number },
  gap = 8
): { left: number; top: number } {
  // Clamped at both ends, not just the far one: a caller that centres a surface
  // on something — the selection bubble subtracts half its own width — can hand
  // over a negative coordinate, and a surface taller or wider than the window
  // has to settle at the near edge rather than the far one.
  const fit = (start: number, size: number, viewport: number) =>
    Math.min(Math.max(gap, start), Math.max(gap, viewport - size - gap));
  return {
    left: fit(anchor.x, rect.width, window.innerWidth),
    top: fit(anchor.y, rect.height, window.innerHeight)
  };
}

let nextOverlayId = 0;

/**
 * Position a floating element at a viewport point, clamped inside the viewport,
 * and close it on the usual escape hatches.
 *
 * The listeners bind a frame late on purpose: opening a menu from a `mousedown`
 * would otherwise see that very event bubble to `window` and close it again.
 */
export function useFloating(
  visible: Ref<boolean>,
  anchor: Ref<FloatingAnchor>,
  close: () => void,
  options: {
    closeOnScroll?: boolean;
    /**
     * 触发这个浮层的元素。它通常位于浮层 DOM 之外（UeColorPanel 还被 Teleport
     * 到 body），若按「点击外部」处理，同一次真实点击的首个 mousedown 会先关闭
     * 浮层，紧接着的 click 又把它打开——按钮就永远收不起来。
     */
    inside?: () => Element | null;
  } = {}
) {
  const element = ref<HTMLElement>();
  const position = ref({ left: 0, top: 0 });
  // 每个浮层都要有自己的栈标识：叠放顺序是页面级事实，同一次 Escape 只能关
  // 掉最上面那个。
  const overlayId = `ue-floating-${nextOverlayId++}`;

  async function place() {
    position.value = { left: anchor.value.x, top: anchor.value.y };
    await nextTick();

    const el = element.value;
    if (!el) return;

    position.value = clampToViewport(anchor.value, el.getBoundingClientRect());
  }

  // A flyout opened *from* a floating surface (the table menu's colour panel) is
  // teleported to <body> too, so `contains` reports it as "outside" and both the
  // click-away and the Escape would close the surface underneath it. Treat any
  // event that originates inside a flyout as belonging to whoever opened it: the
  // flyout closes itself, its opener stays put.
  const inFlyout = (event: Event) => {
    const target = event.target as HTMLElement | null;
    const flyout = target?.closest?.('[data-ue-flyout]');
    return !!flyout && flyout !== element.value;
  };

  const onPointerDown = (event: MouseEvent) => {
    const target = event.target as Node;
    const owner = options.inside?.() ?? null;
    if (
      element.value &&
      !element.value.contains(target) &&
      !inFlyout(event) &&
      !(owner && owner.contains(target))
    )
      close();
  };
  const onKey = (event: KeyboardEvent) => {
    // 只有叠放栈顶的浮层响应 Escape：否则它下方的 AI 面板会同时收到这一击，
    // 把正在展示的生成结果丢掉。
    if (event.key === 'Escape' && !inFlyout(event) && isTop(overlayId)) close();
  };

  // `scroll` 不冒泡，但仍会到达 window 上的捕获监听——包括浮层自身可滚动
  // 主体的滚动。只有页面滚离锚点时，才应该关闭它。
  const onScroll = (event: Event) => {
    if (inFlyout(event)) return;
    const target = event.target;
    if (target instanceof Node && element.value?.contains(target)) return;
    close();
  };

  let frame = 0;

  function bind() {
    // 栈登记不延后：Escape 可能在监听器真正绑定前就到达，而叠放顺序从打开那
    // 一刻起就必须正确。
    push(overlayId);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      window.addEventListener('mousedown', onPointerDown, true);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', close);
      if (options.closeOnScroll !== false) window.addEventListener('scroll', onScroll, true);
    });
  }

  function unbind() {
    pop(overlayId);
    cancelAnimationFrame(frame);
    window.removeEventListener('mousedown', onPointerDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', onScroll, true);
  }

  // 初次挂载就可见（宿主预开菜单）时 watcher 不会触发——值没有变化——所以
  // onMounted 要补一次定位与绑定，否则浮层既不会摆位也收不到 Escape。
  onMounted(() => {
    if (!visible.value) return;
    void place();
    bind();
  });

  watch(visible, (open) => {
    if (open) {
      void place();
      bind();
    } else {
      unbind();
    }
  });

  watch(anchor, () => {
    if (visible.value) void place();
  });

  onBeforeUnmount(unbind);

  return { element, position, place };
}
