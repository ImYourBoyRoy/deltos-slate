<script lang="ts">
  import type { CompatibilityTarget, Issue, LinkInfo, OpenedDocument, SearchResult } from '../lib/types';
  import { uniqueKeyed } from '../lib/keyed-list';
  import { layout } from '../lib/layout-policy.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import OutlineList from './OutlineList.svelte';
  import WindowedList from './WindowedList.svelte';

  export type InspectorPanel = 'outline' | 'links' | 'backlinks' | 'issues' | 'properties';
  type VoidAction = () => void;

  let {
    panel = 'outline',
    open = true,
    backlinks = [],
    backlinksStatus = 'Open a workspace to find inbound Markdown links.',
    onBacklink,
    active,
    activeHeadingSlug,
    issues,
    editing,
    issueFilter,
    compatibilityTarget,
    compatibilityIssueCount,
    onPanelChange,
    onTablistKeydown,
    onCollapse,
    onHeading,
    onLink,
    onIssue,
    onFixIssue,
    onLearnMore,
    onOpenLink,
    onIssueFilterChange,
  }: {
    panel?: InspectorPanel;
    /** False while the sidebar is collapsed or the phone drawer is closed: no panel rows are built then. */
    open?: boolean;
    backlinks?: SearchResult[];
    backlinksStatus?: string;
    onBacklink?: (result: SearchResult) => void;
    active: OpenedDocument | null;
    activeHeadingSlug?: string | undefined;
    issues: Issue[];
    editing: boolean;
    issueFilter: 'all' | 'compatibility';
    compatibilityTarget: CompatibilityTarget;
    compatibilityIssueCount: number;
    onPanelChange: (panel: InspectorPanel) => void;
    onTablistKeydown: (event: KeyboardEvent) => void;
    onCollapse: VoidAction;
    onHeading: (slug: string) => void;
    onLink: (link: LinkInfo) => void;
    onOpenLink: (target: string) => void;
    onIssue: (issue: Issue) => void;
    onFixIssue: (issue: Issue) => void;
    onLearnMore: (url: string) => void;
    onIssueFilterChange: (filter: 'all' | 'compatibility') => void;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  // Phones have the room for the whole word; the narrow desktop pane shows one
  // icon per panel (the word stays as the tooltip and the accessible name).
  const panels = $derived<[InspectorPanel, string, IconName][]>([
    ['outline', 'Outline', 'outline'],
    ['links', 'Links', 'link'],
    ['backlinks', 'Backlinks', 'documents'],
    ['issues', 'Issues', 'warning'],
    ['properties', phone ? 'Properties' : 'Props', 'info'],
  ]);

  const issueKey = (issue: Issue) => `${issue.mapId ?? ''}|${issue.code ?? ''}|${issue.sourceByteStart ?? ''}|${issue.title}`;
  const linkKey = (link: LinkInfo) => `${link.mapId ?? ''}|${link.kind}|${link.target}|${link.label}`;
  const backlinkKey = (result: SearchResult) => `${result.documentId}|${result.line}|${result.snippet}`;
  let keyedIssues = $derived(uniqueKeyed(issues, issueKey));
  let keyedLinks = $derived(uniqueKeyed(active?.links ?? [], linkKey));
  let keyedBacklinks = $derived(uniqueKeyed(backlinks, backlinkKey));
</script>

<aside class="right-sidebar" aria-label="Document intelligence">
  <div class="right-tabs">
    {#if phone}
      <div class="drawer-title-row"><h2 class="drawer-title">Inspect</h2><button class="collapse-button panel-collapse-control" type="button" aria-label="Collapse right sidebar" aria-expanded="true" onclick={onCollapse}><Icon name="close" size={24} /></button></div>
    {/if}
    <div class="right-panel-tabs" role="tablist" aria-label="Document panels">
      {#each panels as [value, label, icon]}
        <button id={'right-' + value + '-tab'} class:active={panel === value} type="button" role="tab" aria-selected={panel === value} aria-controls={panel === value && active ? 'right-' + value + '-panel' : undefined} tabindex={panel === value ? 0 : -1} title={phone ? undefined : label} onclick={() => onPanelChange(value)} onkeydown={onTablistKeydown}>{#if phone}{label}{:else}<Icon name={icon} size={17} /><span class="visually-hidden">{label}</span>{/if}</button>
      {/each}
    </div>
    {#if !phone}
      <button class="collapse-button panel-collapse-control" type="button" aria-label="Collapse right sidebar" aria-expanded="true" onclick={onCollapse}><Icon name="forward" size={16} /></button>
    {/if}
  </div>
  {#if active && open}
    <div id={'right-' + panel + '-panel'} role="tabpanel" aria-labelledby={'right-' + panel + '-tab'} tabindex="0">
      {#if panel === 'outline'}
        <div class="panel-list"><div class="panel-title">Document outline</div><OutlineList headings={active.headings} activeSlug={activeHeadingSlug} onSelect={onHeading} /></div>
      {:else if panel === 'links'}
        <div class="panel-list"><div class="panel-title">Links in this document <span>{active.links.length}</span></div><WindowedList items={keyedLinks} itemKey={(entry) => entry.key} label="Links in this document" estimate={phone ? 64 : 50}>{#snippet row({ item: link })}<div class="link-entry"><button class="info-row" type="button" title="Select this link in the rendered preview and source" onclick={() => onLink(link)}><span class="status-dot" class:external={link.kind === 'external'}></span><span><strong>{link.label || link.target}</strong><small>{link.target}</small></span></button><button class="link-open-button" type="button" title="Open link" aria-label={`Open ${link.label || link.target}`} onclick={() => onOpenLink(link.target)}><Icon name="link" size={phone ? 22 : 15} /></button></div>{/snippet}</WindowedList>{#if !active.links.length}<p class="muted-copy">No links found.</p>{/if}</div>
      {:else if panel === 'backlinks'}
        <div class="panel-list"><div class="panel-title">Backlinks</div>
          <WindowedList items={keyedBacklinks} itemKey={(entry) => entry.key} label="Backlinks" estimate={phone ? 64 : 50}>{#snippet row({ item: result })}<button class="backlink-row" type="button" onclick={() => onBacklink?.(result)}><strong>{result.relativePath}</strong><small>Line {result.line} · {result.snippet}</small></button>{/snippet}</WindowedList>
          <p class="muted-copy" role="status">{backlinksStatus}</p>
        </div>
      {:else if panel === 'issues'}
        <div class="panel-list"><div class="panel-title"><span>Issues</span><span>{issues.length}</span></div><div class="issue-filters" role="group" aria-label="Issue scope"><button class:active={issueFilter === 'all'} type="button" onclick={() => onIssueFilterChange('all')}>All</button><button class:active={issueFilter === 'compatibility'} type="button" disabled={compatibilityTarget === 'none'} onclick={() => onIssueFilterChange('compatibility')}>GitHub README <span>{compatibilityIssueCount}</span></button></div><WindowedList items={keyedIssues} itemKey={(entry) => entry.key} label="Issues" estimate={phone ? 88 : 70}>{#snippet row({ item: issue })}<div class="issue-entry"><button class="issue-row" type="button" title={issue.sourceByteStart !== undefined ? 'Select this exact issue in the source editor' : issue.mapId ? 'Select this issue in the source editor' : issue.detail} onclick={() => onIssue(issue)}><span class:issue-error={issue.severity === 'error'} class:issue-warning={issue.severity === 'warning'} class:issue-info={issue.severity === 'info'} class="issue-icon" aria-hidden="true"><Icon name={issue.severity === 'info' ? 'info' : 'warning'} size={phone ? 22 : 15} /></span><span><strong>{issue.title}</strong><small>{issue.detail}</small><small class="issue-meta">{issue.severity}{issue.code ? ' · ' + issue.code : ''}</small></span></button><div class="issue-actions">{#if issue.fix}<button class="issue-action" type="button" disabled={!editing} title={editing ? issue.fix.label : 'Enable editing to apply this fix'} onclick={(event) => { event.stopPropagation(); onFixIssue(issue); }}>Fix</button>{/if}{#if issue.learnMore}<button class="issue-action" type="button" onclick={(event) => { event.stopPropagation(); onLearnMore(issue.learnMore!); }}>Learn more</button>{/if}</div></div>{/snippet}</WindowedList>{#if !issues.length}<p class="muted-copy success-copy">{issueFilter === 'compatibility' ? '✓ No GitHub README advisories for this document.' : '✓ No issues detected.'}</p>{/if}</div>
      {:else}
        <div class="panel-list properties"><div class="panel-title">Properties</div><dl><dt>File</dt><dd>{active.meta.fileName}</dd><dt>Location</dt><dd title={active.meta.path}>{active.meta.path}</dd><dt>Size</dt><dd>{Math.max(1, Math.round(active.meta.bytes / 1024))} KB</dd><dt>Encoding</dt><dd>{active.meta.encoding}</dd><dt>Line endings</dt><dd>{active.meta.lineEnding}</dd><dt>Profile</dt><dd>{active.meta.profile}</dd></dl></div>
      {/if}
    </div>
  {:else if !active}
    <div class="empty-sidebar"><span class="empty-symbol" aria-hidden="true"><Icon name="outline" size={28} strokeWidth={1.5} /></span><p>Open a document to see its outline, links, issues, and properties.</p></div>
  {/if}
</aside>
