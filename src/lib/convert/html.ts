// ./src/lib/convert/html.ts
// A saved web page to Markdown, through the sanitizing conversion that paste uses. Pictures inside
// the page become files; nothing is loaded from the network.
import { htmlToMarkdown } from '../clipboard';

export interface PageImage {
  name: string;
  mime: string;
  base64: string;
}

export interface ConvertedPage {
  markdown: string;
  images: PageImage[];
  notes: string[];
}

/** How each picture type starts, in base64. The declared type is not trusted. */
const SIGNATURES = [
  ['iVBORw0KGgo', 'png', 'image/png'],
  ['/9j/', 'jpg', 'image/jpeg'],
  ['R0lGOD', 'gif', 'image/gif'],
  ['UklGR', 'webp', 'image/webp'],
  ['Qk', 'bmp', 'image/bmp'],
] as const;

/** The start of the picture names. Short enough to pass the native check with a number added. */
function slug(name: string): string {
  return name
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 30)
    .replace(/-$/, '') || 'page';
}

const count = (total: number, one: string, many: string) => (total === 1 ? `One ${one}` : `${total} ${many}`);

export async function convertHtml(name: string, html: string): Promise<ConvertedPage> {
  // A document made by DOMParser runs no scripts and loads nothing.
  const page = new DOMParser().parseFromString(html, 'text/html');
  const images: PageImage[] = [];
  const known = new Map<string, string>();
  let online = 0;
  let missing = 0;

  for (const image of page.querySelectorAll('img')) {
    const source = image.getAttribute('src')?.trim() ?? '';
    if (/^https?:/i.test(source)) {
      online += 1;
      continue;
    }
    const data = /^data:image\/[\w.+-]+;base64,([\s\S]+)$/i.exec(source)?.[1]?.replace(/\s+/g, '');
    const type = data && SIGNATURES.find(([start]) => data.startsWith(start));
    if (!data || !type) {
      missing += 1;
      image.replaceWith(image.alt);
      continue;
    }
    let file = known.get(data);
    if (!file) {
      file = `${slug(name)}-${images.length + 1}.${type[1]}`;
      known.set(data, file);
      images.push({ name: file, mime: type[2], base64: data });
    }
    image.setAttribute('src', `assets/${file}`);
  }

  const interactive = page.querySelectorAll('iframe, form, video, audio, canvas, svg, object, embed').length;
  page.querySelectorAll('script, style, noscript, template').forEach((node) => node.remove());
  const markdown = await htmlToMarkdown(page.body.innerHTML);

  const notes: string[] = [];
  if (missing) notes.push(count(missing, 'picture is not inside this file and was left out.', 'pictures are not inside this file and were left out.'));
  if (online) notes.push(count(online, 'picture is still on the web, not in this document.', 'pictures are still on the web, not in this document.'));
  if (interactive) notes.push('Forms, videos, drawings and other active parts of the page were left out.');
  if (!markdown.trim()) notes.push('No text was found in this file.');
  return { markdown: markdown.trim() ? `${markdown}\n` : '', images, notes };
}
