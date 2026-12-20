import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIALOG_STACK_CONTEXT, DialogStack } from '../lib/dialog-stack.svelte';
import { layout } from '../lib/layout-policy.svelte';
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
