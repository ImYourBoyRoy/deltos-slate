import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import { layout } from '../lib/layout-policy.svelte';
import { library } from '../lib/library.svelte';
import RecentDocuments from './RecentDocuments.svelte';

const IMPORT_ID = '0123456789abcdef0123456789abcdef';
const IMPORTED = `/data/data/com.markdownnative.desktop/imports/${IMPORT_ID}/Trip plan.md`;
const NORMAL = 'C:\\Docs\\Project\\README.md';

function renderRecent(paths: string[] = [IMPORTED, NORMAL]) {
  const props = {
    paths,
    onClose: vi.fn(),
    onOpen: vi.fn(),
    onRemove: vi.fn(),
    onClear: vi.fn(),
    onOpenFile: vi.fn(),
  };
  render(RecentDocuments, {
    props,
    context: new Map([[DIALOG_STACK_CONTEXT, new DialogStack()]]),
  });
  return props;
}

afterEach(() => { layout.kind = 'regular'; });

describe('RecentDocuments on desktop', () => {
  it('keeps the modal with full paths', async () => {
    const props = renderRecent([NORMAL]);
    expect(screen.getByRole('dialog', { name: 'Open recent Markdown files' })).toBeTruthy();
    expect(screen.getByText(NORMAL)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: /^README\.md/ }));
    expect(props.onOpen).toHaveBeenCalledWith(NORMAL);
  });
});

describe('RecentDocuments on phones', () => {
  for (const kind of ['compact', 'short'] as const) {
    it(`lists names and context instead of raw paths (${kind})`, async () => {
      layout.kind = kind;
      const props = renderRecent();
      expect(screen.getByRole('dialog', { name: 'Recent' }).classList.contains('bottom-sheet')).toBe(true);
      expect(screen.getByText('Trip plan')).toBeTruthy();
      expect(screen.getByText('Imported copy')).toBeTruthy();
      expect(screen.getByText('README')).toBeTruthy();
      expect(screen.getByText('Project')).toBeTruthy();
      expect(document.body.textContent).not.toContain('/data/data');
      expect(document.body.textContent).not.toContain(IMPORT_ID);
      expect(document.body.textContent).not.toContain('C:\\Docs');
      expect(screen.queryByText('Open Recent')).toBeNull();
      expect(document.querySelector('.eyebrow')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: /^Trip plan/ }));
      expect(props.onOpen).toHaveBeenCalledWith(IMPORTED);
      await fireEvent.click(screen.getByRole('button', { name: 'Remove README from recent files' }));
      expect(props.onRemove).toHaveBeenCalledWith(NORMAL);
      await fireEvent.click(screen.getByRole('button', { name: 'Clear history' }));
      expect(props.onClear).toHaveBeenCalledTimes(1);
      await fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
      expect(props.onOpenFile).toHaveBeenCalledTimes(1);
      await fireEvent.click(screen.getByRole('button', { name: 'Close Recent' }));
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
  }

  it('shows an empty state and no clear action without history', () => {
    layout.kind = 'compact';
    renderRecent([]);
    expect(screen.getByText('No recent documents yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear history' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open file' })).toBeTruthy();
  });
});

describe('RecentDocuments pinned group', () => {
  it('lists pins first, keeps a stale pin removable but unopenable, and offers Show all past eight', async () => {
    library.pinned = [{ path: NORMAL, exists: true }, { path: 'C:\\Docs\\Missing.md', exists: false }];
    const many = Array.from({ length: 11 }, (_, index) => `C:\\Docs\\n${index}.md`);
    const props = renderRecent([NORMAL, ...many]);
    expect(screen.getByRole('group', { name: 'Pinned Markdown files' }).textContent).toContain('README.md');
    expect((screen.getByRole('button', { name: /^Missing\.md/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Unpin README.md' }).getAttribute('aria-pressed')).toBe('true');
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Missing.md from pinned files' }));
    expect(props.onRemove).not.toHaveBeenCalled();
    library.pinned = [];
  });

  it('shows eight recents on phones with a Show all control', async () => {
    layout.kind = 'compact';
    const many = Array.from({ length: 11 }, (_, index) => `C:\\Docs\\n${index}.md`);
    renderRecent(many);
    expect(screen.getAllByRole('button', { name: /^Remove n\d+ from recent files$/ })).toHaveLength(8);
    await fireEvent.click(screen.getByRole('button', { name: 'Show all 11' }));
    expect(screen.getAllByRole('button', { name: /^Remove n\d+ from recent files$/ })).toHaveLength(11);
    library.showAllRecent = false;
  });
});
