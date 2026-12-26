/**
 * A single HTML file that looks like the reader and needs nothing else:
 * images are embedded, math becomes MathML, diagrams become SVG and code keeps
 * its colours. There is no script in it and it loads nothing from the network.
 */
import { highlightSpans } from './code-highlight';
import { isDrawnFence } from './drawn-fences';
import { escapeHtml } from './app-utils';
import { fetchRemoteAsset, resolveAsset } from './ipc';
import { renderDiagram, renderMathPreview, type RichContentContext } from './markdown-view-rich-content';
import { sanitizeImageAsset } from './safe-image';
import type { BundleReport, MarkdownProfile } from './types';

export interface HtmlExportInput {
  documentId: string;
  title: string;
  /** The sanitized HTML of the current render. */
  html: string;
  headingSlugs: readonly string[];
  profile: MarkdownProfile;
  includeRemote: boolean;
  /** Light colours on white whatever the theme, for printing. */
  paper?: boolean;
}

/** Theme colours copied into the file, so it matches what the reader shows. */
const TOKENS = [
  'panel', 'panel-2', 'text', 'heading', 'muted', 'border', 'accent', 'link', 'code-bg', 'code-text',
  'quote-rule', 'table-line', 'positive', 'warning', 'danger', 'editor-link', 'editor-heading', 'editor-keyword',
  'editor-literal', 'editor-string', 'editor-escape', 'editor-type', 'editor-property', 'editor-meta',
] as const;

const STYLES = `
*{box-sizing:border-box}
body{max-width:52rem;margin:0 auto;padding:2.5rem 1.25rem 4rem;color:var(--text);background:var(--panel);font:1rem/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:break-word}
h1,h2,h3,h4,h5,h6{margin:1.6em 0 .6em;color:var(--heading);line-height:1.25}
h1{margin-top:0;font-size:2rem}h2{font-size:1.5rem}h3{font-size:1.25rem}h4,h5,h6{font-size:1rem}
h1,h2{padding-bottom:.25em;border-bottom:1px solid var(--border)}
a{color:var(--link)}
img,svg,video{max-width:100%;height:auto}
code,pre,kbd{font-family:"Cascadia Code","SFMono-Regular",Consolas,monospace;font-size:.875em}
code{padding:.15em .35em;border-radius:4px;color:var(--code-text);background:var(--code-bg)}
pre{overflow-x:auto;padding:1rem;border-radius:8px;background:var(--code-bg);line-height:1.5}
pre code{padding:0;background:none;font-size:inherit}
kbd{padding:.1em .4em;border:1px solid var(--border);border-radius:4px;background:var(--panel-2)}
blockquote{margin:1em 0;padding:0 1em;border-left:4px solid var(--quote-rule);color:var(--muted)}
table{display:block;width:max-content;max-width:100%;overflow-x:auto;border-collapse:collapse}
th,td{padding:.4em .8em;border:1px solid var(--table-line)}th{background:var(--panel-2)}
hr{border:0;border-top:1px solid var(--border);margin:2em 0}
li:has(>input[type=checkbox]){list-style:none}li>input[type=checkbox]{appearance:none;box-sizing:border-box;position:relative;width:1.05em;height:1.05em;margin:0 .5em 0 -1.55em;border:1.5px solid var(--muted);border-radius:4px;vertical-align:-.16em}li>input[type=checkbox]:checked::after{content:'';position:absolute;left:.28em;top:.06em;width:.28em;height:.56em;border:solid var(--text);border-width:0 .14em .14em 0;transform:rotate(45deg)}li>input[type=checkbox]+p{display:inline}
.markdown-alert{margin:1em 0;padding:.25em 1em;border-left:4px solid var(--link)}
.markdown-alert-title{font-weight:600;color:var(--link)}
.markdown-alert-tip{border-color:var(--positive)}.markdown-alert-tip .markdown-alert-title{color:var(--positive)}
.markdown-alert-warning{border-color:var(--warning)}.markdown-alert-warning .markdown-alert-title{color:var(--warning)}
.markdown-alert-caution{border-color:var(--danger)}.markdown-alert-caution .markdown-alert-title{color:var(--danger)}
.markdown-alert-important{border-color:var(--accent)}.markdown-alert-important .markdown-alert-title{color:var(--accent)}
.footnotes{margin-top:3em;border-top:1px solid var(--border);color:var(--muted);font-size:.875em}
.diagram-output{margin:1.25em 0;text-align:center}.diagram-output svg{width:auto;max-height:80vh}
.math-output{overflow-x:auto;text-align:center}
.k-keyword{color:var(--editor-keyword)}.k-literal,.k-inserted{color:var(--editor-literal)}.k-string{color:var(--editor-string)}.k-escape{color:var(--editor-escape)}.k-type{color:var(--editor-type)}.k-property{color:var(--editor-property)}.k-meta{color:var(--editor-meta)}.k-heading{color:var(--editor-heading)}.k-link{color:var(--editor-link)}.k-deleted{color:var(--danger)}
@media print{body{max-width:none;padding:0}pre,blockquote,table,img,svg,.markdown-alert{break-inside:avoid}h1,h2,h3{break-after:avoid}}
`;

const REMOTE = /^https?:\/\//i;

async function embedImages(host: HTMLElement, input: HtmlExportInput): Promise<BundleReport> {
  const report: BundleReport = { embedded: 0, skipped: [] };
  const loaded = new Map<string, Promise<string>>();
  const load = (target: string) => {
    let pending = loaded.get(target);
    if (!pending) {
      pending = (REMOTE.test(target) ? fetchRemoteAsset(target) : resolveAsset(input.documentId, target))
        .then((asset) => sanitizeImageAsset(asset).dataUri);
      loaded.set(target, pending);
    }
    return pending;
  };
  // One file has one look, so `<picture>` keeps its plain image.
  for (const source of host.querySelectorAll('picture > source')) source.remove();
  await Promise.all([...host.querySelectorAll('img')].map(async (image) => {
    const target = image.dataset.mediaSrc?.trim() || image.getAttribute('src')?.trim() || '';
    if (!target || target.startsWith('data:')) return;
    if (REMOTE.test(target) && !input.includeRemote) {
      // Still a link, so the file loads nothing by itself.
      const link = document.createElement('a');
      link.href = target;
      link.textContent = image.alt || target;
      image.replaceWith(link);
      report.skipped.push(`${target} (online image)`);
      return;
    }
    try {
      image.src = await load(target);
      image.removeAttribute('data-media-src');
      report.embedded += 1;
    } catch {
      image.replaceWith(`[${image.alt || target}]`);
      report.skipped.push(`${target} (could not be read)`);
    }
  }));
  return report;
}

/** Players need their file next to them or a network connection: keep the link. */
function linkMedia(host: HTMLElement) {
  for (const media of host.querySelectorAll<HTMLElement>('video, audio, iframe')) {
    const source = media.querySelector<HTMLElement>('source');
    const target = [media, source].map((item) => item?.dataset.mediaSrc || item?.getAttribute('src')).find(Boolean);
    const link = document.createElement('a');
    if (target) link.setAttribute('href', target);
    link.textContent = media.getAttribute('title') || target || 'Media';
    media.replaceWith(link);
  }
}

async function colourCode(pre: HTMLElement, language: string) {
  const code = pre.querySelector('code');
  const source = code?.textContent ?? '';
  if (!code || !source) return;
  const spans = await highlightSpans(language, source).catch(() => []);
  if (!spans.length) return;
  const parts: (Node | string)[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.from < at) continue;
    if (span.from > at) parts.push(source.slice(at, span.from));
    const node = document.createElement('span');
    node.className = `k-${span.name}`;
    node.textContent = source.slice(span.from, span.to);
    parts.push(node);
    at = span.to;
  }
  parts.push(source.slice(at));
  code.replaceChildren(...parts);
}

/** Remove what only the app uses: editing hooks, source positions, buttons. */
function strip(host: HTMLElement) {
  for (const node of host.querySelectorAll('button, .katex-html, script')) node.remove();
  for (const node of host.querySelectorAll<HTMLElement>('*')) {
    for (const { name } of [...node.attributes]) {
      if (name.startsWith('data-') || name === 'contenteditable' || name === 'tabindex') node.removeAttribute(name);
    }
  }
}

export async function buildStandaloneHtml(input: HtmlExportInput): Promise<{ html: string; report: BundleReport }> {
  const host = document.createElement('div');
  // Diagrams are measured, so the page must be laid out, but nobody sees it.
  host.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:-10000px;width:800px;';
  // The same block of tokens the theme picker previews (themes.css).
  if (input.paper) host.dataset.themePreview = 'paper';
  host.inert = true;
  host.setAttribute('aria-hidden', 'true');
  // Parsed in an inert document first: no image request can leave from here.
  const parsed = new DOMParser().parseFromString(input.html, 'text/html');
  for (const image of parsed.querySelectorAll('img[src]')) {
    image.setAttribute('data-media-src', image.getAttribute('src') ?? '');
    image.removeAttribute('src');
  }
  for (const source of parsed.querySelectorAll('picture > source')) source.remove();
  linkMedia(parsed.body);
  host.append(...[...parsed.body.childNodes].map((node) => document.importNode(node, true)));
  host.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading, index) => {
    const slug = input.headingSlugs[index];
    if (slug) heading.id = slug;
  });
  document.body.append(host);
  try {
    const context: RichContentContext = {
      host,
      profile: input.profile,
      isCurrentRender: () => host.isConnected,
      getExternalSourceSelection: () => null,
      rebuildMappedElementIndex: () => undefined,
      applyMapHighlights: () => undefined,
      applyExternalSourceSelection: () => undefined,
    };
    await renderMathPreview(context);
    for (const pre of [...host.querySelectorAll('pre')]) {
      const code = pre.querySelector('code');
      const language = /language-(\S+)/i.exec(code?.className ?? '')?.[1]?.toLowerCase();
      if (!code || !language) continue;
      if (isDrawnFence(language) && input.profile !== 'commonmarkStrict') await renderDiagram(context, pre, code.textContent ?? '', code.className);
      else await colourCode(pre, language);
    }
    const report = await embedImages(host, input);
    strip(host);
    const computed = getComputedStyle(host);
    const tokens = TOKENS.map((name) => `--${name}:${computed.getPropertyValue(`--${name}`).trim()}`)
      .filter((entry) => !entry.endsWith(':'));
    if (input.paper) tokens.push('--panel:#fff');
    const scheme = computed.colorScheme === 'dark' ? 'dark' : 'light';
    const html = `<!doctype html>
<html lang="${escapeHtml(document.documentElement.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(input.title)}</title>
<style>:root{color-scheme:${scheme};${tokens.join(';')}}${STYLES}</style>
</head>
<body>
${host.innerHTML}
</body>
</html>
`;
    return { html, report };
  } finally {
    host.remove();
  }
}
