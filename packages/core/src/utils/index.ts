/**
 * 纯工具入口。
 *
 * 根入口会静态引入 Tiptap / ProseMirror（扩展定义需要它们），而这些依赖的
 * 包没有声明 `sideEffects`，消费方即使只用一个工具函数也会把整棵依赖树打进来。
 * 只需要浏览器判断、URL 白名单、颜色换算或图片处理的宿主，从
 * `@ultra-editor/core/utils` 导入即可，完全绕开编辑器依赖。
 */
export { isBrowser } from './env';
export { isSafeImageUrl, isSafeLinkUrl, MAX_DATA_IMAGE_CHARS } from './url';
export { contrastText, hexToHsv, hsvToHex, normalizeHex, readableInk, type HSV } from './color';
export { isImeComposing } from './ime';
export {
  transformImage,
  rotateImage,
  loadImage,
  canvasToBlob,
  DEFAULT_IMAGE_PROCESSING_LIMITS,
  type ImageTransform,
  type ImageProcessingLimits
} from './image';
export {
  dataUrlUpload,
  defaultImageFetcher,
  formatSize,
  isAcceptedFile,
  resolveUploadOptions,
  resolveUploadConcurrency,
  DEFAULT_MAX_IMAGE_SIZE,
  DEFAULT_UPLOAD_CONCURRENCY,
  type OptionSource,
  type ResolvedUpload,
  type UploadHandler,
  type ImageFetcher,
  type UploadOptions
} from '../upload';
