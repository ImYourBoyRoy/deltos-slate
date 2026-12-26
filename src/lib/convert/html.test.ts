import { describe, expect, it } from 'vitest';
import { looksLikeGoogleLink } from './google';
import { convertHtml } from './html';

const PNG = 'iVBORw0KGgoAAAANSUhEUg==';

describe('convertHtml', () => {
  it('keeps the structure and turns pictures inside the page into files', async () => {
    const page = await convertHtml('My Page.html', `<html><head><title>T</title><style>p{}</style></head><body>
      <h1>Head</h1><ul><li>one<ul><li>two</li></ul></li></ul>
      <table><tr><th>a</th></tr><tr><td>b</td></tr></table>
      <img alt="Dot" src="data:image/png;base64,${PNG}"><img src="data:image/png;base64,${PNG}"></body></html>`);
    expect(page.markdown).toContain('# Head');
    expect(page.markdown).toMatch(/- one\n\s+- two/);
    expect(page.markdown).toMatch(/\| a\s*\|/);
    expect(page.markdown).toContain('![Dot](assets/my-page-1.png)');
    expect(page.markdown).not.toContain('data:');
    expect(page.images).toEqual([{ name: 'my-page-1.png', mime: 'image/png', base64: PNG }]);
    expect(page.notes).toEqual([]);
  });

  it('drops scripts and says what is missing', async () => {
    const page = await convertHtml('x.html', `<p onclick="evil()">Text<script>evil()</script></p>
      <a href="javascript:evil()">link</a><img src="page_files/a.png" alt="Photo"><img src="file:///c:/a.png">
      <img src="data:image/svg+xml;base64,PHN2Zz4="><img src="https://example.com/a.png"><iframe src="https://example.com"></iframe>`);
    expect(page.markdown).not.toMatch(/evil|file:|page_files|svg/);
    expect(page.markdown).toContain('Photo');
    expect(page.markdown).toContain('https://example.com/a.png');
    expect(page.images).toEqual([]);
    expect(page.notes).toEqual([
      '3 pictures are not inside this file and were left out.',
      'One picture is still on the web, not in this document.',
      'Forms, videos, drawings and other active parts of the page were left out.',
    ]);
  });

  it('goes by what a picture is, and keeps names short and plain', async () => {
    const page = await convertHtml(`${'Ünï '.repeat(40)}.html`, `<img src="data:image/jpeg;base64,${PNG}">`);
    expect(page.images[0]?.name).toMatch(/^[a-z0-9-]{1,32}\.png$/);
  });
});

describe('looksLikeGoogleLink', () => {
  it('accepts the three editors only', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    expect(looksLikeGoogleLink(` https://docs.google.com/document/d/${id}/edit `)).toBe(true);
    expect(looksLikeGoogleLink(`docs.google.com/spreadsheets/u/0/d/${id}`)).toBe(true);
    for (const bad of ['', `http://docs.google.com/document/d/${id}`, `https://docs.google.com/forms/d/${id}`, `https://evil.org/docs.google.com/document/d/${id}`]) {
      expect(looksLikeGoogleLink(bad)).toBe(false);
    }
  });
});
