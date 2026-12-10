import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createTranslator, type ImageFetcher } from '@ultra-editor/core';
import UeCropper from './UeCropper.vue';

/**
 * jsdom has no canvas and decodes no images, so the export path — a real
 * `transformImage` from core — has to be given all three: a 2D context, a
 * `toBlob`, and an `Image` that actually loads. Everything the maths is asserted
 * on below comes back out of these.
 */
const ctx = {
  translate: vi.fn(),
  rotate: vi.fn(),
  scale: vi.fn(),
  drawImage: vi.fn()
};

let exported: HTMLCanvasElement | null = null;
let toBlobResult: Blob | null = null;

/** The canvas core exports through is never attached to the document; catch it here. */
function contextFor(canvas: HTMLCanvasElement) {
  exported = canvas;
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeImage {
  crossOrigin = '';
  naturalWidth = 800;
  naturalHeight = 600;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  #src = '';

  get src() {
    return this.#src;
  }

  set src(value: string) {
    this.#src = value;
    queueMicrotask(() => this.onload?.());
  }
}

/** jsdom reports every rect as 0×0; the cropper needs a stage with a real size. */
const rect = (width: number, height: number) =>
  ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({})
  }) as DOMRect;

let wrapper: VueWrapper;
let fetchImage: ImageFetcher;

const stage = () => document.body.querySelector<HTMLElement>('.ue-crop__stage');
const image = () => document.body.querySelector<HTMLImageElement>('.ue-crop__img');
const canvas = () => document.body.querySelector<HTMLElement>('.ue-crop__canvas');
const box = () => document.body.querySelector<HTMLElement>('.ue-crop__box');
const handle = (corner: 'nw' | 'ne' | 'sw' | 'se') =>
  document.body.querySelector<HTMLElement>(`.ue-crop__handle--${corner}`);
const tool = (title: string) =>
  document.body.querySelector<HTMLButtonElement>(`.ue-crop__tools .ue-btn[title="${title}"]`);
const footerButton = (label: string) =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>('.ue-dialog__footer .ue-btn')).find(
    (entry) => entry.textContent?.trim() === label
  );

async function open(
  options: { src?: string; fetchImage?: ImageFetcher | undefined; omitFetcher?: boolean } = {}
) {
  wrapper = mount(UeCropper, {
    attachTo: document.body,
    props: {
      modelValue: false,
      src: options.src ?? '/photo.png',
      fetchImage: options.omitFetcher ? undefined : (options.fetchImage ?? fetchImage),
      t: createTranslator('zh-CN')
    }
  });

  // The dialog loads its image on the closed→open transition, exactly as the host drives it.
  await wrapper.setProps({ modelValue: true });
  await flushPromises();
  return wrapper;
}

/** The natural size only exists once the browser has decoded the image — jsdom never does. */
async function decode(width = 800, height = 600) {
  const img = image();
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true });
  Object.defineProperty(img, 'naturalHeight', { value: height, configurable: true });
  // Read before the load event: `scale` recomputes off the stage's rect the moment
  // the natural size lands. A preview half the size of the original.
  stage()!.getBoundingClientRect = () => rect(width / 2, height / 2);

  img!.dispatchEvent(new Event('load'));
  await nextTick();
}

function drag(target: Element | null, dx: number, dy: number, release = true) {
  target?.dispatchEvent(
    new MouseEvent('mousedown', { clientX: 0, clientY: 0, bubbles: true, button: 0 })
  );
  // 真实拖拽期间 buttons 为 1；为 0 是「按键已松开」的收尾信号。
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: dx, clientY: dy, buttons: 1 }));
  if (release) document.dispatchEvent(new MouseEvent('mouseup'));
}

const geometry = () => ({
  left: box()?.style.left,
  top: box()?.style.top,
  width: box()?.style.width,
  height: box()?.style.height
});

beforeEach(() => {
  document.body.innerHTML = '';
  toBlobResult = new Blob(['png'], { type: 'image/png' });
  exported = null;

  fetchImage = vi.fn(async () => new Blob(['jpeg'], { type: 'image/jpeg' }));

  vi.stubGlobal('Image', FakeImage);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    return contextFor(this);
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
    callback(toBlobResult);
  });
});

afterEach(() => {
  wrapper.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ctx.translate.mockClear();
  ctx.rotate.mockClear();
  ctx.scale.mockClear();
  ctx.drawImage.mockClear();
});

describe('loading the source', () => {
  it('loads immediately when it is first mounted open', async () => {
    wrapper = mount(UeCropper, {
      attachTo: document.body,
      props: {
        modelValue: true,
        src: '/photo.png',
        fetchImage,
        t: createTranslator('zh-CN')
      }
    });
    await flushPromises();

    expect(fetchImage).toHaveBeenCalledWith('/photo.png');
    expect(image()?.src).toMatch(/^blob:/);
  });

  it('pulls the bytes through the injected fetcher rather than the network', async () => {
    const network = vi.spyOn(globalThis, 'fetch');

    await open({ src: '/photo.png' });

    expect(fetchImage).toHaveBeenCalledWith('/photo.png');
    expect(network).not.toHaveBeenCalled();
    expect(image()?.src).toMatch(/^blob:/);
  });

  it('falls back to a same-origin fetch when the host injects no fetcher', async () => {
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue({ ok: true, blob: async () => new Blob(['x']) } as Response);

    await open({ omitFetcher: true });

    expect(network).toHaveBeenCalledWith('/photo.png', { credentials: 'same-origin' });
    expect(image()?.src).toMatch(/^blob:/);
  });

  it('does not treat an HTTP error response as image bytes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 404,
      blob: async () => new Blob(['not found'])
    } as Response);

    await open({ omitFetcher: true });

    // 404 的 body 不是图片；改回按 URL 加载，让 <img> 自己决定成败。
    expect(image()?.src).toContain('/photo.png');
  });

  it('shows a placeholder while the bytes are still on their way', async () => {
    let release!: (blob: Blob) => void;
    const pending = new Promise<Blob>((resolve) => (release = resolve));

    await open({ fetchImage: () => pending });
    expect(document.body.querySelector('.ue-crop__loading')).not.toBeNull();
    expect(image()).toBeNull();

    release(new Blob(['jpeg']));
    await flushPromises();

    expect(document.body.querySelector('.ue-crop__loading')).toBeNull();
    expect(image()).not.toBeNull();
  });

  it('crops straight from the URL when the image cannot be fetched', async () => {
    await open({ fetchImage: () => Promise.reject(new Error('cors')) });

    expect(image()?.src).toContain('/photo.png');
  });

  it('ignores a fetch that lands after the dialog moved on to another image', async () => {
    let release!: (blob: Blob) => void;
    const stale = new Promise<Blob>((resolve) => (release = resolve));
    const fetcher = vi
      .fn<ImageFetcher>()
      .mockReturnValueOnce(stale)
      .mockResolvedValue(new Blob(['current'], { type: 'image/png' }));

    await open({ src: '/stale.png', fetchImage: fetcher });
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, src: '/current.png' });
    await flushPromises();

    const current = image()?.src;
    expect(current).toMatch(/^blob:/);

    release(new Blob(['stale']));
    await flushPromises();

    expect(image()?.src).toBe(current);
  });

  it('ignores a fetch that fails after the dialog moved on to another image', async () => {
    let reject!: (error: Error) => void;
    const stale = new Promise<Blob>((_resolve, fail) => (reject = fail));
    const fetcher = vi
      .fn<ImageFetcher>()
      .mockReturnValueOnce(stale)
      .mockResolvedValue(new Blob(['current'], { type: 'image/png' }));

    await open({ src: '/stale.png', fetchImage: fetcher });
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, src: '/current.png' });
    await flushPromises();

    const current = image()?.src;

    reject(new Error('cors'));
    await flushPromises();

    // The stale failure must not fall back to *its* src over the live image.
    expect(image()?.src).toBe(current);
  });

  it('revokes the object URL it created when the dialog closes', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await open();
    const url = image()?.src;

    await wrapper.setProps({ modelValue: false });

    expect(revoke).toHaveBeenCalledWith(url);
  });

  it('has nothing to revoke when it never made an object URL', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await open({ fetchImage: () => Promise.reject(new Error('cors')) });

    await wrapper.setProps({ modelValue: false });

    expect(revoke).not.toHaveBeenCalled();
  });
});

describe('a source image that fails to decode', () => {
  /** 让 fallback 成功、但 <img> 解码失败：模拟 404/损坏文件。 */
  async function failDecode(fetcher: ImageFetcher = () => Promise.reject(new Error('cors'))) {
    await open({ fetchImage: fetcher });
    image()!.dispatchEvent(new Event('error'));
    await nextTick();
  }

  it('reports the failure and replaces the preview with an error state', async () => {
    await failDecode();

    expect(wrapper.emitted('error')).toEqual([['图片加载失败，请重试']]);
    expect(document.body.querySelector('.ue-crop__error')?.textContent).toContain('图片加载失败');
    // 空白画布和裁剪框都不该再出现。
    expect(image()).toBeNull();
    expect(box()).toBeNull();
  });

  it('disables rotating and confirming until the image is usable', async () => {
    await failDecode();

    expect(tool('顺时针旋转 90°')?.disabled).toBe(true);
    expect(tool('逆时针旋转 90°')?.disabled).toBe(true);
    expect(footerButton('确定')?.disabled).toBe(true);
  });

  it('retries the load and clears the error on success', async () => {
    const fetcher = vi
      .fn<ImageFetcher>()
      .mockRejectedValueOnce(new Error('cors'))
      .mockResolvedValueOnce(new Blob(['ok'], { type: 'image/png' }));
    await failDecode(fetcher);

    document.body.querySelector<HTMLButtonElement>('.ue-crop__error .ue-btn')!.click();
    await flushPromises();

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('.ue-crop__error')).toBeNull();
    expect(image()?.src).toMatch(/^blob:/);
  });
});

describe('the crop box', () => {
  it('starts as the whole image, scaled down to fit the stage', async () => {
    await open();
    await decode(800, 600);

    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '400px', height: '300px' });
  });

  it('re-fits the preview when the stage is resized', async () => {
    let fire: (() => void) | null = null;
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        fire = () => callback([], {} as ResizeObserver);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);

    await open();
    await decode(800, 600);
    expect(geometry()).toMatchObject({ width: '400px', height: '300px' });

    // 窗口或布局变化让 stage 变小：预览必须按新尺寸重新缩放，而不是保持旧比例。
    stage()!.getBoundingClientRect = () => rect(200, 150);
    fire!();
    await nextTick();

    expect(geometry()).toMatchObject({ width: '200px', height: '150px' });
    expect(image()?.style.width).toBe('200px');
  });

  it('resizes from the south-east corner', async () => {
    await open();
    await decode();

    drag(handle('se'), -100, -75);
    await nextTick();

    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '300px', height: '225px' });
  });

  it('resizes from the north-west corner, moving the origin with it', async () => {
    await open();
    await decode();

    drag(handle('nw'), 100, 50);
    await nextTick();

    expect(geometry()).toEqual({ left: '100px', top: '50px', width: '300px', height: '250px' });
  });

  it('resizes from the north-east corner', async () => {
    await open();
    await decode();

    drag(handle('ne'), -100, 50);
    await nextTick();

    expect(geometry()).toEqual({ left: '0px', top: '50px', width: '300px', height: '250px' });
  });

  it('resizes from the south-west corner', async () => {
    await open();
    await decode();

    drag(handle('sw'), 100, -75);
    await nextTick();

    expect(geometry()).toEqual({ left: '100px', top: '0px', width: '300px', height: '225px' });
  });

  it('refuses to shrink below a grabbable minimum', async () => {
    await open();
    await decode();

    drag(handle('se'), -1000, -1000);
    await nextTick();

    expect(geometry()).toMatchObject({ width: '12px', height: '12px' });
  });

  it('moves the box without resizing it', async () => {
    await open();
    await decode();
    drag(handle('se'), -100, -75);

    drag(box(), 50, 25);
    await nextTick();

    expect(geometry()).toEqual({ left: '50px', top: '25px', width: '300px', height: '225px' });
  });

  // The box is laid out inside the element the preview rotates, so its left/top are
  // in the image's axes while the pointer moves in screen axes. Each case parks the
  // box at 200,150 (of a 400x300 crop in an 800x600 image), applies the preview
  // transform, then drags 50,25 on screen — i.e. 100,50 in image pixels.
  const NUDGED: Array<{ name: string; apply: string[]; expected: { left: string; top: string } }> =
    [
      { name: '顺时针旋转', apply: ['顺时针旋转 90°'], expected: { left: '125px', top: '25px' } },
      {
        name: '旋转半圈',
        apply: ['顺时针旋转 90°', '顺时针旋转 90°'],
        expected: { left: '50px', top: '50px' }
      },
      { name: '逆时针旋转', apply: ['逆时针旋转 90°'], expected: { left: '75px', top: '125px' } },
      { name: '水平翻转', apply: ['水平翻转'], expected: { left: '50px', top: '100px' } },
      { name: '垂直翻转', apply: ['垂直翻转'], expected: { left: '150px', top: '50px' } }
    ];

  it.each(NUDGED)('keeps the box under the pointer after $name', async ({ apply, expected }) => {
    await open();
    await decode();
    // 正方形 stage 让 0°/90° 的适配比例都停在 0.5，这里只考察旋转轴映射。
    stage()!.getBoundingClientRect = () => rect(400, 400);
    drag(handle('se'), -200, -150);
    drag(box(), 100, 75);
    await nextTick();
    expect(geometry()).toMatchObject({ left: '100px', top: '75px' });

    for (const title of apply) tool(title)?.click();
    await nextTick();

    drag(box(), 50, 25);
    await nextTick();
    expect(geometry()).toMatchObject(expected);
  });

  it('keeps the box inside the image when it is dragged past the edge', async () => {
    await open();
    await decode();
    drag(handle('se'), -100, -75);

    drag(box(), 1000, 1000);
    await nextTick();

    expect(geometry()).toMatchObject({ left: '100px', top: '75px' });
  });

  it.each([1, 2])('ignores a drag started with mouse button %i', async (button) => {
    await open();
    await decode();

    // 右键菜单和中键滚动都不是拖拽；不校验按键就会跟着指针改裁剪框。
    handle('se')!.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 0, clientY: 0, bubbles: true, button })
    );
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: -100, clientY: -75 }));
    document.dispatchEvent(new MouseEvent('mouseup'));
    await nextTick();

    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '400px', height: '300px' });
  });

  it('keeps a box inside a source image smaller than the minimum crop', async () => {
    await open();
    // 20×20 的源图比 24px 的最小裁剪边还小：把手柄往图里推不能把左边推到负数。
    await decode(20, 20);
    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '10px', height: '10px' });

    drag(handle('nw'), 10, 10);
    await nextTick();

    // 整张图就是能裁的全部：origin 留在 0，尺寸不越界。
    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '10px', height: '10px' });
  });

  it('stops following the pointer once the button is released', async () => {
    await open();
    await decode();

    drag(box(), 0, 0);
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 200, clientY: 200, buttons: 1 }));
    await nextTick();

    expect(geometry()).toMatchObject({ left: '0px', top: '0px' });
  });

  it('stops following the pointer when the mouseup was lost outside the window', async () => {
    await open();
    await decode();

    // 在窗口外松开：document 收不到 mouseup，监听仍然挂着。
    drag(handle('se'), -100, -75, false);
    await nextTick();
    expect(geometry()).toMatchObject({ width: '300px', height: '225px' });

    // 回到页面只移动鼠标：buttons 为 0 说明按键已经松开，不能再改裁剪框。
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 200, clientY: 200, buttons: 0 }));
    await nextTick();
    expect(geometry()).toMatchObject({ width: '300px', height: '225px' });
  });

  it('finishes the previous drag before starting a new one', async () => {
    await open();
    await decode();
    const remove = vi.spyOn(document, 'removeEventListener');

    // 上一次 mouseup 丢失，监听残留；新的 mousedown 必须先解绑旧的。
    drag(box(), 10, 10, false);
    remove.mockClear();
    box()!.dispatchEvent(
      new MouseEvent('mousedown', { clientX: 0, clientY: 0, bubbles: true, button: 0 })
    );

    expect(remove).toHaveBeenCalledWith('mousemove', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('mouseup', expect.any(Function));
    document.dispatchEvent(new MouseEvent('mouseup'));
  });

  it('tracks the pointer in natural pixels when the stage cannot be measured', async () => {
    await open();

    // No stage rect stub: jsdom — and a stage inside a hidden container — measures
    // 0×0, which makes the preview scale 0. The drag has to stay usable anyway.
    const img = image();
    Object.defineProperty(img, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(img, 'naturalHeight', { value: 600, configurable: true });
    img!.dispatchEvent(new Event('load'));
    await nextTick();

    drag(handle('se'), -200, -150);
    await nextTick();
    footerButton('确定')?.click();
    await flushPromises();

    expect(exported?.width).toBe(600);
    expect(exported?.height).toBe(450);
  });

  it('strands no drag listeners when the editor is torn down mid-drag', async () => {
    await open();
    await decode();
    const remove = vi.spyOn(document, 'removeEventListener');

    drag(box(), 10, 10, false);
    wrapper.unmount();

    expect(remove).toHaveBeenCalledWith('mousemove', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('mouseup', expect.any(Function));
  });
});

describe('rotate, flip and reset', () => {
  it('turns the preview a quarter turn clockwise', async () => {
    await open();
    await decode();

    tool('顺时针旋转 90°')?.click();
    await nextTick();

    expect(canvas()?.style.transform).toBe('rotate(90deg) scale(1, 1)');
  });

  it('wraps a counter-clockwise turn round to 270 rather than going negative', async () => {
    await open();
    await decode();

    tool('逆时针旋转 90°')?.click();
    await nextTick();

    expect(canvas()?.style.transform).toBe('rotate(270deg) scale(1, 1)');
  });

  it('refits a landscape image to its rotated bounding box', async () => {
    await open();
    await decode(800, 600);
    // 720×288 的 stage：rotation 改变后 scale 必须按旋转后的包围盒重算。
    stage()!.getBoundingClientRect = () => rect(720, 288);

    tool('顺时针旋转 90°')?.click();
    await nextTick();
    // 90°：包围盒 600×800 → scale = 0.36，图片元素按自身 800×600 显示成 288×216。
    expect(image()?.style.width).toBe('288px');
    expect(image()?.style.height).toBe('216px');

    // 180°：包围盒回到 800×600 → scale = 0.48；270° 又是 0.36。
    tool('顺时针旋转 90°')?.click();
    await nextTick();
    expect(image()?.style.width).toBe('384px');
    expect(image()?.style.height).toBe('288px');

    tool('顺时针旋转 90°')?.click();
    await nextTick();
    expect(image()?.style.width).toBe('288px');
    expect(image()?.style.height).toBe('216px');

    tool('顺时针旋转 90°')?.click();
    await nextTick();
    expect(image()?.style.width).toBe('384px');
    expect(image()?.style.height).toBe('288px');
  });

  it('comes back to square after four turns', async () => {
    await open();
    await decode();

    for (let turn = 0; turn < 4; turn++) tool('顺时针旋转 90°')?.click();
    await nextTick();

    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(1, 1)');
  });

  it('flips the preview horizontally and back', async () => {
    await open();
    await decode();

    tool('水平翻转')?.click();
    await nextTick();
    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(-1, 1)');

    tool('水平翻转')?.click();
    await nextTick();
    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(1, 1)');
  });

  it('flips the preview vertically and back', async () => {
    await open();
    await decode();

    tool('垂直翻转')?.click();
    await nextTick();
    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(1, -1)');

    tool('垂直翻转')?.click();
    await nextTick();
    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(1, 1)');
  });

  it('puts every adjustment back the way it was', async () => {
    await open();
    await decode();

    drag(handle('se'), -100, -75);
    tool('顺时针旋转 90°')?.click();
    tool('水平翻转')?.click();
    tool('垂直翻转')?.click();
    await nextTick();

    tool('重置')?.click();
    await nextTick();

    expect(canvas()?.style.transform).toBe('rotate(0deg) scale(1, 1)');
    expect(geometry()).toEqual({ left: '0px', top: '0px', width: '400px', height: '300px' });
  });
});

describe('exporting', () => {
  it('exports the cropped region at the image’s natural resolution, not the preview’s', async () => {
    await open();
    await decode(800, 600);

    // A 600×450 crop shown as a 300×225 preview.
    drag(handle('se'), -100, -75);
    await nextTick();

    footerButton('确定')?.click();
    await flushPromises();

    expect(exported?.width).toBe(600);
    expect(exported?.height).toBe(450);
    expect(ctx.drawImage).toHaveBeenCalledWith(
      expect.anything(),
      0,
      0,
      600,
      450,
      -300,
      -225,
      600,
      450
    );

    const blob = wrapper.emitted('confirm')?.[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    // Exported from the fetched bytes, not from the original URL.
    expect(vi.mocked(fetchImage).mock.lastCall?.[0]).toMatch(/^blob:/);
  });

  it('exports from the source URL when confirm beats a re-fetch', async () => {
    let release!: (blob: Blob) => void;
    const fetcher = vi
      .fn<ImageFetcher>()
      .mockResolvedValueOnce(new Blob(['first'], { type: 'image/png' }))
      .mockReturnValueOnce(new Promise<Blob>((resolve) => (release = resolve)))
      .mockResolvedValue(new Blob(['export'], { type: 'image/png' }));

    await open({ src: '/photo.png', fetchImage: fetcher });
    await decode(800, 600);

    // Reopening revokes the object URL and starts a fetch that has not landed yet —
    // but the size decoded last time is still on record, so confirm is live.
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true });
    await nextTick();

    footerButton('确定')?.click();
    await flushPromises();

    expect(fetcher).toHaveBeenNthCalledWith(3, '/photo.png');
    expect(wrapper.emitted('confirm')).toHaveLength(1);

    release(new Blob(['late']));
  });

  it('rasterises the rotation and the flips into the exported pixels', async () => {
    await open();
    await decode(800, 600);

    drag(handle('se'), -100, -75);
    tool('顺时针旋转 90°')?.click();
    tool('水平翻转')?.click();
    await nextTick();

    footerButton('确定')?.click();
    await flushPromises();

    // A quarter turn swaps the exported canvas' axes.
    expect(exported?.width).toBe(450);
    expect(exported?.height).toBe(600);
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(ctx.scale).toHaveBeenCalledWith(-1, 1);
    expect(wrapper.emitted('confirm')).toHaveLength(1);
  });

  it('exports without a transparent edge from a source smaller than the minimum crop', async () => {
    await open();
    await decode(20, 20);
    drag(handle('nw'), 10, 10);
    await nextTick();

    footerButton('确定')?.click();
    await flushPromises();

    // 源矩形一旦越过图片（负坐标或超出 natural），drawImage 就会在结果边缘
    // 留下透明像素。
    expect(ctx.drawImage.mock.calls[0]?.slice(1, 5)).toEqual([0, 0, 20, 20]);
    expect(exported?.width).toBe(20);
    expect(exported?.height).toBe(20);
  });

  it('reports a failed export instead of emitting a broken blob', async () => {
    await open();
    await decode();
    toBlobResult = null;

    footerButton('确定')?.click();
    await flushPromises();

    expect(wrapper.emitted('confirm')).toBeUndefined();
    expect(wrapper.emitted('error')).toEqual([['图片导出失败，请重试']]);
    // A failed export leaves the dialog open so the author can try again.
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it('exports nothing before the image has been decoded', async () => {
    await open();

    footerButton('确定')?.click();
    await flushPromises();

    expect(wrapper.emitted('confirm')).toBeUndefined();
    expect(wrapper.emitted('error')).toBeUndefined();
  });

  it('runs one export at a time, however often the button is pressed', async () => {
    await open();
    await decode();

    footerButton('确定')?.click();
    footerButton('确定')?.click();
    await flushPromises();

    expect(wrapper.emitted('confirm')).toHaveLength(1);
  });

  it('closes without exporting when the author cancels', async () => {
    await open();
    await decode();

    footerButton('取消')?.click();
    await nextTick();

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(wrapper.emitted('confirm')).toBeUndefined();
  });
});
