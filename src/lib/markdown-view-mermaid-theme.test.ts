import { afterEach, describe, expect, it, vi } from 'vitest';

const render = vi.fn();
const initialize = vi.fn();
vi.mock('mermaid', () => ({ default: { initialize, render } }));

import { renderDiagram, type RichContentContext } from './markdown-view-rich-content';

function context(host: HTMLElement): RichContentContext {
  return {
    host,
    profile: 'github',
    isCurrentRender: () => true,
    getExternalSourceSelection: () => null,
    rebuildMappedElementIndex: vi.fn(),
    applyMapHighlights: vi.fn(),
    applyExternalSourceSelection: vi.fn(),
    onOpenMedia: vi.fn(),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.style.removeProperty('--panel-2');
  render.mockReset();
  initialize.mockReset();
});

describe('Mermaid diagrams follow the theme', () => {
  it('renders mounted diagrams again with the new palette when the theme changes', async () => {
    render.mockImplementation(async () => ({
      svg: `<svg viewBox="0 0 10 10" width="10" height="10"><rect fill="${
        initialize.mock.calls.at(-1)?.[0].themeVariables.primaryColor
      }"/></svg>`,
    }));
    document.documentElement.style.setProperty('--panel-2', '#eeeeee');
    const host = document.createElement('article');
    const pre = document.createElement('pre');
    host.append(pre);
    document.body.append(host);
    const richContext = context(host);

    await renderDiagram(richContext, pre, 'graph TD; A-->B', 'language-mermaid');
    const output = host.querySelector<HTMLElement>('.diagram-output')!;
    expect(output.querySelector('rect')?.getAttribute('fill')).toBe('#eeeeee');
    expect(render).toHaveBeenCalledTimes(1);

    document.documentElement.style.setProperty('--panel-2', '#222222');
    document.dispatchEvent(new CustomEvent('markdown-desktop:themechange', { detail: { theme: 'ink' } }));
    await vi.waitFor(() => expect(output.querySelector('rect')?.getAttribute('fill')).toBe('#222222'));

    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1]?.[1]).toBe('graph TD; A-->B');
    const svg = output.querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Mermaid diagram');
    expect(svg.hasAttribute('width')).toBe(false);
    expect(output.querySelectorAll('.diagram-preview-trigger')).toHaveLength(1);

    // The preview opens the current drawing, not the one that was replaced.
    output.querySelector<HTMLButtonElement>('.diagram-preview-trigger')!.click();
    const media = vi.mocked(richContext.onOpenMedia!).mock.calls[0]![0] as { svgMarkup: string };
    expect(media.svgMarkup).toContain('#222222');
  });

  it('keeps the existing drawing when a refresh fails, and ignores diagrams that left the page', async () => {
    render.mockResolvedValueOnce({ svg: '<svg viewBox="0 0 1 1"><rect fill="#111111"/></svg>' });
    const host = document.createElement('article');
    const pre = document.createElement('pre');
    host.append(pre);
    document.body.append(host);
    await renderDiagram(context(host), pre, 'graph TD; A-->B', 'language-mermaid');
    const output = host.querySelector<HTMLElement>('.diagram-output')!;

    render.mockRejectedValueOnce(new Error('boom'));
    document.dispatchEvent(new CustomEvent('markdown-desktop:themechange'));
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    expect(output.querySelector('rect')?.getAttribute('fill')).toBe('#111111');

    host.remove();
    document.dispatchEvent(new CustomEvent('markdown-desktop:themechange'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(render).toHaveBeenCalledTimes(2);
  });
});
