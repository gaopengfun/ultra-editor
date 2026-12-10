import type { ImageFetcher } from '../upload';
import { defaultImageFetcher } from '../upload';
import { isBrowser } from './env';

/**
 * Pull the source through fetch and hand the canvas a same-origin object URL.
 * Pointing a canvas straight at a cross-origin `src` taints it and makes
 * `toBlob` throw; going via a blob sidesteps that entirely.
 */
async function srcToObjectUrl(
  src: string,
  fetchImage: ImageFetcher
): Promise<{ url: string; type: string; revoke: () => void }> {
  try {
    const blob = await fetchImage(src);
    const url = URL.createObjectURL(blob);
    return { url, type: blob.type, revoke: () => URL.revokeObjectURL(url) };
  } catch {
    // Same-origin sources still export fine from the raw src; cross-origin ones
    // will surface as a toBlob error that the caller reports. Without a blob we
    // cannot read the MIME type, so the caller falls back to PNG — the safe
    // choice when the source might carry transparency.
    return { url: src, type: '', revoke: () => {} };
  }
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  // 服务端没有 Image 构造函数；给出可读的错误，而不是 ReferenceError。
  if (!isBrowser()) return Promise.reject(new Error('image-loading-requires-browser'));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image-load-failed'));
    img.src = url;
  });
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type = 'image/png',
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('canvas-export-failed'))),
      type,
      quality
    );
  });
}

export interface ImageTransform {
  /** Degrees clockwise; only right angles are supported. */
  rotate?: 0 | 90 | 180 | 270 | -90 | -180 | -270;
  flipH?: boolean;
  flipV?: boolean;
  /** Crop box in natural pixels of the source image, applied before rotation. */
  crop?: { left: number; top: number; width: number; height: number };
  /**
   * Output MIME type. Defaults to JPEG for a JPEG source and PNG otherwise:
   * re-encoding a phone photo as PNG multiplies its size by 5–10×.
   */
  type?: string;
  /** Encoder quality for lossy formats; ignored by PNG. */
  quality?: number;
}

/** 0.9 keeps a photo visually lossless while staying well under upload caps. */
const DEFAULT_JPEG_QUALITY = 0.9;

export interface ImageProcessingLimits {
  /** Reject decoded sources above this pixel count before allocating a canvas. */
  maxSourcePixels?: number;
  /** Downscale exports so their canvas never exceeds this pixel count. */
  maxOutputPixels?: number;
  /** Downscale exports so neither canvas edge exceeds this size. */
  maxDimension?: number;
}

export const DEFAULT_IMAGE_PROCESSING_LIMITS: Required<ImageProcessingLimits> = {
  maxSourcePixels: 80_000_000,
  maxOutputPixels: 16_000_000,
  maxDimension: 8192
};

function positiveLimit(value: number | undefined, fallback: number) {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 夹进 `[0, max]`；非有限值返回 NaN，由调用方判为非法裁切。 */
const clampCropAxis = (value: number, max: number) =>
  Number.isFinite(value) ? Math.min(Math.max(0, value), max) : Number.NaN;

/**
 * Rasterise a transform into a new blob. Rotation is a real pixel rotation, not
 * a CSS transform, so the result survives serialisation into plain HTML.
 */
export async function transformImage(
  src: string,
  transform: ImageTransform,
  fetchImage: ImageFetcher = defaultImageFetcher,
  limits: ImageProcessingLimits = {}
): Promise<Blob> {
  const { url, type: sourceType, revoke } = await srcToObjectUrl(src, fetchImage);
  try {
    const img = await loadImage(url);
    const maxSourcePixels = positiveLimit(
      limits.maxSourcePixels,
      DEFAULT_IMAGE_PROCESSING_LIMITS.maxSourcePixels
    );
    if (
      !img.naturalWidth ||
      !img.naturalHeight ||
      img.naturalWidth * img.naturalHeight > maxSourcePixels
    ) {
      throw new Error('image-too-large-to-process');
    }
    const box = transform.crop ?? {
      left: 0,
      top: 0,
      width: img.naturalWidth,
      height: img.naturalHeight
    };
    // 越界的裁剪框会让 drawImage 静默填透明像素；夹进图像边界，非有限值或零
    // 面积则直接失败，避免调用方拿到一张带透明边的坏图。
    const left = clampCropAxis(box.left, img.naturalWidth);
    const top = clampCropAxis(box.top, img.naturalHeight);
    const width = clampCropAxis(box.width, img.naturalWidth - left);
    const height = clampCropAxis(box.height, img.naturalHeight - top);
    if (!(width > 0 && height > 0)) throw new Error('crop-invalid');
    const crop = { left, top, width, height };
    const rotate = (transform.rotate ?? 0) % 360;
    const quarterTurn = Math.abs(rotate) === 90 || Math.abs(rotate) === 270;
    const sourceWidth = quarterTurn ? crop.height : crop.width;
    const sourceHeight = quarterTurn ? crop.width : crop.height;
    const maxOutputPixels = positiveLimit(
      limits.maxOutputPixels,
      DEFAULT_IMAGE_PROCESSING_LIMITS.maxOutputPixels
    );
    const maxDimension = positiveLimit(
      limits.maxDimension,
      DEFAULT_IMAGE_PROCESSING_LIMITS.maxDimension
    );
    const outputScale = Math.min(
      1,
      maxDimension / sourceWidth,
      maxDimension / sourceHeight,
      Math.sqrt(maxOutputPixels / (sourceWidth * sourceHeight))
    );

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sourceWidth * outputScale));
    canvas.height = Math.max(1, Math.round(sourceHeight * outputScale));

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas-unavailable');

    ctx.translate(canvas.width / 2, canvas.height / 2);
    if (rotate) ctx.rotate((rotate * Math.PI) / 180);
    ctx.scale(transform.flipH ? -1 : 1, transform.flipV ? -1 : 1);
    ctx.drawImage(
      img,
      crop.left,
      crop.top,
      crop.width,
      crop.height,
      -(crop.width * outputScale) / 2,
      -(crop.height * outputScale) / 2,
      crop.width * outputScale,
      crop.height * outputScale
    );

    const outputType = transform.type ?? (sourceType === 'image/jpeg' ? 'image/jpeg' : 'image/png');
    return await canvasToBlob(
      canvas,
      outputType,
      transform.quality ?? (outputType === 'image/jpeg' ? DEFAULT_JPEG_QUALITY : undefined)
    );
  } finally {
    revoke();
  }
}

/** Convenience wrapper for the right-click rotate action. */
export const rotateImage = (
  src: string,
  degrees: 90 | -90,
  fetchImage?: ImageFetcher,
  limits?: ImageProcessingLimits
): Promise<Blob> => transformImage(src, { rotate: degrees }, fetchImage, limits);
