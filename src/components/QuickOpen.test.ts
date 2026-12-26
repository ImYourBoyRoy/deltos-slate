import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import type { QuickOpenItem } from '../lib/library';
import { layout } from '../lib/layout-policy.svelte';
import QuickOpen from './QuickOpen.svelte';

const items: QuickOpenItem[] = [
  { id: 'p1', kind: 'pinned', label: 'plan.md', detail: 'docs', path: '/w/docs/plan.md' },
  { id: 'r1', kind: 'recent', label: 'readme.md', detail: '', path: '/w/readme.md' },
  { id: 'w1', kind: 'workspace', label: 'roadmap.md', detail: 'docs/2026', path: '/w/docs/2026/roadmap.md' },
  { id: 'm1', kind: 'pinned', label: 'gone.md', detail: '', path: '/w/gone.md', missing: true },
];

function renderQuickOpen() {
  const props = { items, onOpen: vi.fn(), onClose: vi.fn(), onMissing: vi.fn() };
  render(QuickOpen, { props, context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]) });
  return props;
}

const options = () => screen.getAllByRole('option');

describe('QuickOpen on a phone', () => {
  afterEach(() => { layout.kind = 'regular'; });

  it('offers a visible close control and never shows raw paths', async () => {
    layout.kind = 'compact';
    const phoneItems: QuickOpenItem[] = [
      { id: 'i1', kind: 'recent', label: 'Trip plan.md', detail: 'imports', path: '/data/data/com.deltos.slate/imports/0123456789abcdef0123456789abcdef/Trip plan.md' },
    ];
    const props = { items: phoneItems, onOpen: vi.fn(), onClose: vi.fn() };
    render(QuickOpen, { props, context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]) });
    expect(document.body.textContent).not.toContain('/data/data');
    expect(screen.getByText('Opened file')).toBeTruthy();
    expect(screen.getByRole('option').getAttribute('title')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });
});

describe('QuickOpen', () => {
  it('is a combobox over a listbox with every file as an option', () => {
    renderQuickOpen();
    const input = screen.getByRole('combobox', { name: 'Search documents and commands' });
    expect(input.getAttribute('aria-controls')).toBe('quick-open-list');
    expect(screen.getByRole('listbox', { name: 'Results' })).toBeTruthy();
    expect(options()).toHaveLength(4);
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('4 results');
  });

  it('narrows by fuzzy match, emphasises matched characters and shows the folder', async () => {
    renderQuickOpen();
    const input = screen.getByRole('combobox');
    await fireEvent.input(input, { target: { value: 'rdm' } });
    const found = options();
    expect(found.map((option) => option.querySelector('.quick-open-name')?.textContent)).toContain('readme.md');
    const hit = found[0]!.querySelector('mark.quick-open-hit');
    expect(hit).toBeTruthy();
    await fireEvent.input(input, { target: { value: 'zzzz' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toBe('Nothing found');
  });

  it('moves with the arrow keys and opens the active file with Enter', async () => {
    const props = renderQuickOpen();
    const input = screen.getByRole('combobox');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onOpen).toHaveBeenCalledWith(items[1]);
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
  });

  it('does not open a pinned file that is gone, and says so instead', async () => {
    const props = renderQuickOpen();
    const gone = options().find((option) => option.textContent?.includes('gone.md'))!;
    expect(gone.getAttribute('aria-disabled')).toBe('true');
    expect(gone.textContent).toContain('File not found');
    await fireEvent.click(gone);
    expect(props.onOpen).not.toHaveBeenCalled();
    expect(props.onMissing).toHaveBeenCalledWith(items[3]);
  });

  it('opens a clicked option', async () => {
    const props = renderQuickOpen();
    await fireEvent.click(options()[2]!);
    expect(props.onOpen).toHaveBeenCalledWith(items[2]);
  });

  it('finds text and commands too, documents first', async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const result = { documentId: 'd', path: '/w/x.md', relativePath: 'x.md', title: 'Harbour', snippet: 'the [plan] for spring', line: 3 };
    const props = { items, onOpen: vi.fn(), onClose: vi.fn(), findText: vi.fn(async () => [result]), onOpenText: vi.fn(), commands: (query: string) => ([['Plan the day', run]] as const).filter(([title]) => title.toLowerCase().includes(query)) };
    render(QuickOpen, { props, context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]) });
    expect(options()).toHaveLength(4);
    const input = screen.getByRole('combobox');
    await fireEvent.input(input, { target: { value: 'plan' } });
    await vi.advanceTimersByTimeAsync(300);
    const names = options().map((option) => option.querySelector('.quick-open-name')?.textContent);
    expect(names[0]).toBe('plan.md');
    expect(names.slice(-2)).toEqual(['Harbour', 'Plan the day']);
    expect(screen.getByText('the plan for spring')).toBeTruthy();
    await fireEvent.click(options().at(-2)!);
    expect(props.onOpenText).toHaveBeenCalledWith(result);
    await fireEvent.keyDown(input, { key: 'End', ctrlKey: true });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(run).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
