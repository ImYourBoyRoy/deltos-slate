/**
 * What the printer gets: the same complete page the web export writes.
 *
 * The reader itself is one fixed screen that draws diagrams and loads images as
 * they scroll into view, so printing it would give one page with gaps. This page
 * sits beside the app, hidden on screen (print.css), with its own styles in a
 * shadow root so neither affects the other.
 */
import { setStyledMarkup } from './csp-nonce';

const ID = 'print-page';

export function clearPrintPage() {
  document.getElementById(ID)?.remove();
}

/** `html` is the output of `buildStandaloneHtml`: sanitized, and it loads nothing. */
export function showPrintPage(html: string, keep = false) {
  clearPrintPage();
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const host = document.createElement('div');
  host.id = ID;
  host.setAttribute('aria-hidden', 'true');
  const root = host.attachShadow({ mode: 'open' });
  const page = document.createElement('main');
  page.className = 'page';
  setStyledMarkup(page, parsed.body.innerHTML);
  root.append(page);
  const css = (parsed.head.querySelector('style')?.textContent ?? '')
    .replaceAll(':root{', ':host{')
    .replaceAll('body{', '.page{');
  // A constructed sheet needs no CSP nonce.
  if ('adoptedStyleSheets' in root) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  }
  document.body.append(host);
  // Android prints once for the preview and again to save, so there the page
  // stays until the next print; it costs nothing while hidden.
  if (!keep) window.addEventListener('afterprint', clearPrintPage, { once: true });
}
