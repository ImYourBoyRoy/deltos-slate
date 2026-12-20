import { render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import InspectorSidebar from './InspectorSidebar.svelte';
import type { Issue, OpenedDocument } from '../lib/types';

describe('InspectorSidebar keyed lists', () => {
  it('renders issues that share a line and message without key collisions', () => {
    const issue: Issue = { severity: 'warning', title: 'Duplicate heading', detail: 'Same text twice', code: 'MD024' };
    const active = { id: 'doc', title: 'Doc', headings: [], links: [], issues: [], meta: {} } as unknown as OpenedDocument;
    const issues = [issue, { ...issue }, { ...issue }];
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(InspectorSidebar, {
      props: {
        panel: 'issues',
        active,
        issues,
        editing: false,
        issueFilter: 'all',
        compatibilityTarget: 'none',
        compatibilityIssueCount: 0,
        onPanelChange: vi.fn(),
        onTablistKeydown: vi.fn(),
        onCollapse: vi.fn(),
        onHeading: vi.fn(),
        onLink: vi.fn(),
        onOpenLink: vi.fn(),
        onIssue: vi.fn(),
        onFixIssue: vi.fn(),
        onLearnMore: vi.fn(),
        onIssueFilterChange: vi.fn(),
      },
    });
    expect(screen.getAllByText('Duplicate heading')).toHaveLength(3);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
