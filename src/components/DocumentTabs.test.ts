import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import { defined } from '../test-support';
import DocumentTabs, { documentTabDomId, nextTabIndex } from './DocumentTabs.svelte';

const tabs = [
  { id: 'a', title: 'Alpha', dirty: false },
  { id: 'b', title: 'Beta', dirty: true },
  { id: 'c', title: 'Gamma', dirty: false },
];

function mount(extra: Record<string, unknown> = {}) {
  const handlers = { onSelect: vi.fn(), onClose: vi.fn(), onNew: vi.fn() };
  render(DocumentTabs, { props: { tabs, activeId: 'b', ...handlers, ...extra } });
  return handlers;
}

describe('DocumentTabs tablist', () => {
  it('computes roving-focus targets', () => {
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(nextTabIndex('Home', 1, 3)).toBe(0);
    expect(nextTabIndex('End', 1, 3)).toBe(2);
    expect(nextTabIndex('x', 1, 3)).toBeNull();
    expect(nextTabIndex('Home', 0, 0)).toBeNull();
  });

  it('exposes tab semantics and keeps close buttons outside the tab role', () => {
    mount({ panelId: 'document-surface' });
    expect(screen.getByRole('tablist', { name: 'Open documents' })).toBeTruthy();
    const roleTabs = screen.getAllByRole('tab');
    expect(roleTabs).toHaveLength(3);
    const active = roleTabs.find((tab) => tab.getAttribute('aria-selected') === 'true')!;
    expect(active.id).toBe(documentTabDomId('b'));
    expect(active.getAttribute('aria-controls')).toBe('document-surface');
    expect(active.getAttribute('aria-label')).toContain('unsaved');
    expect(roleTabs.filter((tab) => tab.getAttribute('tabindex') === '0')).toHaveLength(1);
    // A tablist may only own tabs: close buttons are pointer-only and hidden
    // from the accessibility tree (Delete closes from the keyboard).
    const closeButtons = document.querySelectorAll<HTMLElement>('.tab-close');
    expect(closeButtons).toHaveLength(3);
    for (const close of closeButtons) {
      expect(close.getAttribute('aria-hidden')).toBe('true');
      expect(close.getAttribute('tabindex')).toBe('-1');
      expect(roleTabs.some((tab) => tab.contains(close))).toBe(false);
    }
  });

  it('moves focus with arrow keys without activating, and activates on click', async () => {
    const { onSelect, onClose } = mount();
    const [alphaTab, betaTab, gammaTab] = screen.getAllByRole('tab');
    const alpha = defined(alphaTab, 'alpha tab');
    const beta = defined(betaTab, 'beta tab');
    const gamma = defined(gammaTab, 'gamma tab');
    beta.focus();
    await fireEvent.keyDown(beta, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(gamma);
    await fireEvent.keyDown(gamma, { key: 'Home' });
    expect(document.activeElement).toBe(alpha);
    expect(onSelect).not.toHaveBeenCalled();
    await fireEvent.click(gamma);
    expect(onSelect).toHaveBeenCalledWith('c');
    await fireEvent.click(document.querySelectorAll<HTMLElement>('.tab-close')[2]!);
    expect(onClose).toHaveBeenCalledWith('c');
  });

  it('closes the focused tab with Delete and ignores modified Delete', async () => {
    const { onClose } = mount();
    const beta = defined(screen.getAllByRole('tab')[1], 'beta tab');
    await fireEvent.keyDown(beta, { key: 'Delete', ctrlKey: true });
    expect(onClose).not.toHaveBeenCalled();
    await fireEvent.keyDown(beta, { key: 'Delete' });
    expect(onClose).toHaveBeenCalledWith('b');
  });
});

describe('DocumentTabs quiet styling hooks', () => {
  it('shows the title in its own ellipsis span, a bullet (not colour alone) for unsaved tabs and no decorative icon', () => {
    mount();
    const beta = screen.getByRole('tab', { name: 'Beta (unsaved changes)' });
    expect(beta.querySelector('.tab-title')?.textContent).toBe('Beta');
    expect(beta.querySelector('.tab-state.dirty')?.textContent).toBe('•');
    expect(document.querySelector('.tab-icon')).toBeNull();
    expect(document.querySelectorAll('.tab-close svg.icon')).toHaveLength(3);
  });
});

describe('DocumentTabs empty strip', () => {
  it('keeps only the new-tab button, no filler text', () => {
    render(DocumentTabs, { props: { tabs: [], activeId: '', panelId: 'p', onSelect: vi.fn(), onClose: vi.fn(), onNew: vi.fn() } });
    expect(screen.getByRole('button', { name: 'Create a new document' }).getAttribute('title')).toBe('New document');
    expect(document.querySelector('.empty-tabs-bar')?.textContent?.trim()).toBe('');
  });

  it('gives every tab a tooltip with its full title', () => {
    mount();
    expect(screen.getAllByRole('tab').every((tab) => Boolean(tab.getAttribute('title')))).toBe(true);
  });
});
