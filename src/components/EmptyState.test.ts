import { render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it } from 'vitest';
import EmptyState from './EmptyState.svelte';

describe('EmptyState', () => {
  it('shows a quiet icon, a one-line title and optional detail', () => {
    const { container } = render(EmptyState, { props: { icon: 'search', title: 'No results', detail: 'Try another word.', role: 'status' } });
    expect(screen.getByRole('status').textContent).toContain('No results');
    expect(container.querySelector('.empty-state-icon[aria-hidden="true"] svg.icon')).toBeTruthy();
    expect(container.querySelector('.empty-state-detail')?.textContent).toBe('Try another word.');
    expect(container.querySelector('.empty-state-action')).toBeNull();
  });

  it('renders an optional action and omits empty parts', () => {
    const action = createRawSnippet(() => ({ render: () => '<button type="button">Open folder</button>' }));
    const { container } = render(EmptyState, { props: { title: 'No folder open', children: action } });
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeTruthy();
    expect(container.querySelector('.empty-state-icon, .empty-state-detail')).toBeNull();
    expect(container.querySelector('.empty-state')?.getAttribute('role')).toBeNull();
  });
});
