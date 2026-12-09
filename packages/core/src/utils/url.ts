// 与 Tiptap Link 扩展的默认协议列表保持一致：编辑器能建的链接，源码模式
// 也必须读得回来。
const SAFE_LINK_PROTOCOLS = [
  'http:',
  'https:',
  'ftp:',
  'ftps:',
  'mailto:',
  'tel:',
  'callto:',
  'sms:',
  'cid:',
  'xmpp:'
];
const SAFE_IMAGE_PROTOCOLS = ['http:', 'https:', 'data:', 'blob:'];

/**
 * Base64 是二进制的约 4/3 倍。8M 字符对应约 6MB 图像，略高于默认 5MB 上传上限；
 * 再大的 data URL 只可能来自粘贴或未清洗的旧数据，序列化代价不成比例。
 */
export const MAX_DATA_IMAGE_CHARS = 8 * 1024 * 1024;

const SPACE = 0x20;
const DEL = 0x7f;

/**
 * Drop the characters a URL parser ignores, so they cannot smuggle a scheme past us.
 *
 * Browsers strip ASCII tab / LF / CR from anywhere in a URL, and trim leading C0
 * controls and spaces, before parsing. So `java\tscript:alert(1)` is a perfectly
 * good `javascript:` URL to the browser, while looking like a harmless relative
 * path to a naive regex. Detection has to see what the parser sees.
 *
 * Written as a code-point scan rather than a regex character class: control
 * characters in a source file are too easy to mangle, and impossible to review.
 */
function forProtocolDetection(url: string): string {
  let cleaned = '';
  for (const char of url) {
    // `for...of` walks code points, so `char` is never empty and `codePointAt`
    // never comes back undefined — the `??` is for the type, not for a real case.
    /* v8 ignore next */
    const code = char.codePointAt(0) ?? 0;
    if (code <= SPACE || code === DEL) continue;
    cleaned += char;
  }
  return cleaned;
}

function protocolOf(url: string): string | null {
  const cleaned = forProtocolDetection(url);
  // Relative URLs carry no scheme and cannot smuggle one.
  if (/^[./?#]/.test(cleaned)) return null;
  const match = /^([a-z][a-z0-9+\-.]*):/i.exec(cleaned);
  return match ? match[1].toLowerCase() + ':' : null;
}

/** Links written into the document: block `javascript:` and friends. */
export function isSafeLinkUrl(url: string): boolean {
  const protocol = protocolOf(url);
  return protocol === null || SAFE_LINK_PROTOCOLS.includes(protocol);
}

/**
 * Image sources. `data:` is allowed but only for real image payloads — a
 * `data:text/html` src is an XSS vector in some renderers.
 */
export function isSafeImageUrl(url: string): boolean {
  const protocol = protocolOf(url);
  if (protocol === null) return true;
  if (!SAFE_IMAGE_PROTOCOLS.includes(protocol)) return false;
  if (protocol === 'data:') {
    if (url.length > MAX_DATA_IMAGE_CHARS) return false;
    return /^data:image\/[a-z0-9.+-]+[;,]/i.test(forProtocolDetection(url));
  }
  return true;
}
