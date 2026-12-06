import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'hr', 'div', 'span', 'section', 'article', 'header', 'footer',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'abbr', 'kbd', 'cite', 'q',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'blockquote', 'pre', 'code',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'a', 'img', 'figure', 'figcaption',
  'details', 'summary',
  'input' // only for GFM task-list checkboxes (disabled)
];

const ALLOWED_ATTR = [
  'id', 'class', 'title', 'href', 'target', 'rel',
  'src', 'alt', 'width', 'height', 'loading',
  'colspan', 'rowspan', 'align', 'scope',
  'open', 'type', 'checked', 'disabled',
  'aria-label', 'aria-hidden', 'role'
];

let hooksInstalled = false;

function ensureSanitizerHooks() {
  if (hooksInstalled || typeof window === 'undefined') return;
  hooksInstalled = true;

  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    // Enforce safe external links
    if (node.tagName === 'A') {
      const href = (node.getAttribute('href') || '').trim();
      if (!isSafeHref(href)) {
        node.removeAttribute('href');
      } else if (!href.startsWith('#')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }

    // Restrict <input> strictly to disabled GFM task-list checkboxes
    if (node.tagName === 'INPUT') {
      const inputType = (node.getAttribute('type') || '').toLowerCase();
      if (inputType !== 'checkbox') {
        node.remove();
        return;
      }
      node.setAttribute('disabled', 'disabled');
    }

    // Restrict <img src> to http(s) or safe raster data URIs (never SVG data URIs)
    if (node.tagName === 'IMG') {
      const src = (node.getAttribute('src') || '').trim();
      if (!isSafeImageSrc(src)) {
        node.removeAttribute('src');
      }
    }
  });
}

export function isSafeExternalUrl(href: string): boolean {
  const trimmed = (href || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export function isSafeHref(href: string): boolean {
  const trimmed = (href || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  return isSafeExternalUrl(trimmed);
}

function isSafeImageSrc(src: string): boolean {
  const trimmed = (src || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Sanitizes Markdown-rendered HTML using DOMPurify to neutralize XSS, script injection,
 * inline event handlers, iframes, and unsafe URI schemes before rendering or exporting.
 */
export function sanitizeMarkdownHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return '';
  if (typeof window === 'undefined') {
    return escapeHtml(dirtyHtml);
  }
  ensureSanitizerHooks();
  return DOMPurify.sanitize(dirtyHtml, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'button', 'svg', 'math', 'base', 'meta', 'link'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'formaction', 'srcdoc']
  });
}

export const sanitizeRenderedHtml = sanitizeMarkdownHtml;

export function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
