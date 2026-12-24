import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layout } from '../lib/layout-policy.svelte';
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

describe('InspectorSidebar panel tabs', () => {
  const active = { id: 'doc', title: 'Doc', headings: [], links: [], issues: [], meta: {} } as unknown as OpenedDocument;
  const baseProps = () => ({
    active,
    issues: [] as Issue[],
    editing: false,
    issueFilter: 'all' as const,
    compatibilityTarget: 'none' as const,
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
  });
  afterEach(() => { layout.kind = 'regular'; });

  it('desktop: one icon per panel, each keeping its word as accessible name and tooltip', async () => {
    const props = baseProps();
    render(InspectorSidebar, { props });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(['Outline', 'Links', 'Backlinks', 'Issues', 'Props']);
    expect(tabs.every((tab) => tab.querySelector('svg.icon') && tab.getAttribute('title') === tab.textContent?.trim())).toBe(true);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    await fireEvent.click(screen.getByRole('tab', { name: 'Links' }));
    expect(props.onPanelChange).toHaveBeenCalledWith('links');
  });

  it('desktop: the collapse button follows the tabs in tab order', () => {
    render(InspectorSidebar, { props: baseProps() });
    const tablist = screen.getByRole('tablist', { name: 'Document panels' });
    const collapse = screen.getByRole('button', { name: 'Collapse right sidebar' });
    expect(tablist.compareDocumentPosition(collapse) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('phone: keeps the written panel names', () => {
    layout.kind = 'compact';
    render(InspectorSidebar, { props: baseProps() });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent?.trim())).toEqual(['Outline', 'Links', 'Backlinks', 'Issues', 'Properties']);
  });
});

describe('InspectorSidebar on long documents', () => {
  const links = Array.from({ length: 2000 }, (_unused, index) => ({ kind: 'internal', target: `#t-${index}`, label: `Link ${index}`, mapId: `m${index}` }));
  const active = { id: 'doc', title: 'Doc', headings: [], links, issues: [], meta: {} } as unknown as OpenedDocument;
  const props = (extra: Record<string, unknown> = {}) => ({
    active,
    panel: 'links' as const,
    issues: [] as Issue[],
    editing: false,
    issueFilter: 'all' as const,
    compatibilityTarget: 'none' as const,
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
    ...extra,
  });

  it('builds only the visible link rows and still reports the full count', () => {
    const { container } = render(InspectorSidebar, { props: props() });
    expect(container.querySelectorAll('.link-entry').length).toBeLessThan(80);
    expect(container.querySelector('.panel-title span')?.textContent).toBe('2000');
    expect(container.querySelector('[role="listitem"]')?.getAttribute('aria-setsize')).toBe('2000');
  });

  it('builds no panel rows while the sidebar is collapsed, but keeps its tabs', () => {
    const { container } = render(InspectorSidebar, { props: props({ open: false }) });
    expect(container.querySelector('.link-entry')).toBeNull();
    expect(container.querySelector('[role="tabpanel"]')).toBeNull();
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
  });
});
