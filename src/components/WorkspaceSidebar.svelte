<script lang="ts">
  import type { FileNode, SearchResult, WorkspaceInfo, WorkspaceWarning } from '../lib/types';
  import { recentDocumentDirectory, recentDocumentName, recentDocumentSummary } from '../lib/recent-documents';
  import { layout } from '../lib/layout-policy.svelte';
  import FileTree from './FileTree.svelte';
  import Icon from './Icon.svelte';
  import { uniqueKeyed } from '../lib/keyed-list';

  type Panel = 'files' | 'search';
  type VoidAction = () => void;

  let {
    panel = 'files',
    workspace,
    scanDepth,
    treeScanning = false,
    searchQuery = '',
    searchResults = [],
    onPanelChange,
    onTablistKeydown,
    onCollapse,
    onDepthChange,
    onRefresh,
    onOpenTreeNode,
    onOpenFolder,
    onSearch,
    onOpenSearchResult,
    recentDocuments = [],
    activeDocumentPath = '',
    openingRecentPath,
    onOpenRecent,
    onRemoveRecent,
    onClearRecent,
    onOpenFile,
  }: {
    panel?: Panel;
    workspace: WorkspaceInfo | null;
    scanDepth: number;
    treeScanning?: boolean;
    searchQuery?: string;
    searchResults?: SearchResult[];
    onPanelChange: (panel: Panel) => void;
    onTablistKeydown: (event: KeyboardEvent) => void;
    onCollapse: VoidAction;
    onDepthChange: (depth: number) => void;
    onRefresh: VoidAction;
    onOpenTreeNode: (node: FileNode) => void;
    onOpenFolder: VoidAction;
    onSearch: (query: string) => void;
    onOpenSearchResult: (result: SearchResult) => void;
    recentDocuments?: string[];
    activeDocumentPath?: string;
    openingRecentPath?: string | undefined;
    onOpenRecent: (path: string) => void;
    onRemoveRecent: (path: string) => void;
    onClearRecent: () => void;
    /** Phone drawer: the first row of the recent list. */
    onOpenFile?: VoidAction;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  // Without a workspace the phone drawer only has the recent list: no Search tab.
  const shownPanel = $derived(phone && !workspace ? 'files' : panel);
</script>

<aside class="left-sidebar" aria-label="Workspace navigation">
  <div class="sidebar-tabs">
    <div class="panel-tablist" role="tablist" aria-label="Workspace panels">
      <button id="left-files-tab" class:active={shownPanel === 'files'} type="button" role="tab" aria-selected={shownPanel === 'files'} aria-controls={shownPanel === 'files' ? 'left-files-panel' : undefined} tabindex={shownPanel === 'files' ? 0 : -1} onclick={() => onPanelChange('files')} onkeydown={onTablistKeydown}>Files</button>
      {#if workspace || !phone}
      <button id="left-search-tab" class:active={shownPanel === 'search'} type="button" role="tab" aria-selected={shownPanel === 'search'} aria-controls={shownPanel === 'search' ? 'left-search-panel' : undefined} tabindex={shownPanel === 'search' ? 0 : -1} onclick={() => onPanelChange('search')} onkeydown={onTablistKeydown}>Search</button>
      {/if}
    </div>
    <button class="collapse-button panel-collapse-control" type="button" aria-label="Collapse left sidebar" aria-expanded="true" onclick={onCollapse}>{#if phone}<Icon name="close" size={24} />{:else}<span class="collapse-glyph collapse-left-glyph" aria-hidden="true"></span>{/if}</button>
  </div>
  {#if shownPanel === 'files'}
    <div id="left-files-panel" class="sidebar-heading" class:workspace-heading={Boolean(workspace)} role="tabpanel" aria-labelledby="left-files-tab" tabindex="0">
      <span>{workspace?.name ?? 'Recent documents'}</span>
      <span class="heading-actions">
        {#if workspace}
          <label class="depth-control">
            Depth
            <button type="button" aria-label="Decrease scan depth" disabled={scanDepth <= 1 || treeScanning} onclick={() => onDepthChange(scanDepth - 1)}>−</button>
            <strong>{scanDepth}</strong>
            <button type="button" aria-label="Increase scan depth" disabled={scanDepth >= 12 || treeScanning} onclick={() => onDepthChange(scanDepth + 1)}>+</button>
          </label>
        {/if}
        <button type="button" aria-label="Refresh workspace" onclick={onRefresh}>{#if phone}<Icon name="refresh" size={22} />{:else}<span class="workspace-refresh-glyph" aria-hidden="true"></span>{/if}</button>
      </span>
    </div>
    {#if workspace}
      {#if workspace.indexedFiles > 0}
        <div class="file-tree-shell" class:scanning={treeScanning} aria-busy={treeScanning}>
          {#if treeScanning}
            <div class="tree-scan-overlay" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Scanning to depth {scanDepth}…</span></div>
          {/if}
          <div class="file-tree"><FileTree node={workspace.root} onOpen={onOpenTreeNode} /></div>
        </div>
      {:else}
        <div class="empty-sidebar"><span class="empty-symbol">⌁</span><p>No supported Markdown files were found at depth {scanDepth}.</p><button type="button" onclick={onOpenFolder}>Open Another Folder</button></div>
      {/if}
      {#if workspace.warnings.length}
        <div class="scan-warnings" role="status">
          <strong>{workspace.warnings.length} skipped folders</strong>
          {#each uniqueKeyed<WorkspaceWarning>(workspace.warnings.slice(0, 4), (item) => `${item.path}|${item.message}`) as { key, item: warning } (key)}
            <p title={warning.path}>{warning.message}</p>
          {/each}
        </div>
      {/if}
    {:else}
      {#if recentDocuments.length}
        <div class="recent-sidebar">
          <div class="recent-sidebar-header">
            <div class="recent-sidebar-title">{phone ? 'Recent files' : 'Recent Markdown files'}</div>
            <button class="recent-sidebar-clear" type="button" disabled={Boolean(openingRecentPath)} aria-label="Clear recent Markdown file history" title="Clear recent history" onclick={onClearRecent}>Clear</button>
          </div>
          <div class="recent-sidebar-list" role="group" aria-label="Recent Markdown files">
            {#if phone && onOpenFile}
              <div class="recent-sidebar-row open-file-row"><button class="recent-sidebar-item" type="button" onclick={onOpenFile}><span class="recent-sidebar-icon" aria-hidden="true"><Icon name="folder" size={24} /></span><span class="recent-sidebar-copy"><strong>Open file</strong></span></button></div>
            {/if}
            {#each recentDocuments as path (path)}
              <div class="recent-sidebar-row" class:active={path === activeDocumentPath}>
                <button class="recent-sidebar-item" type="button" disabled={openingRecentPath === path} title={path} aria-current={path === activeDocumentPath ? 'page' : undefined} onclick={() => onOpenRecent(path)}>
                  {#if phone}
                    {@const summary = recentDocumentSummary(path)}
                    <span class="recent-sidebar-icon" aria-hidden="true"><Icon name="file" size={24} /></span>
                    <span class="recent-sidebar-copy"><strong>{summary.name}</strong>{#if summary.detail}<small>{summary.detail}</small>{/if}</span>
                  {:else}
                    <span class="recent-sidebar-icon" aria-hidden="true"></span>
                    <span class="recent-sidebar-copy"><strong>{recentDocumentName(path)}</strong><small>{recentDocumentDirectory(path)}</small></span>
                  {/if}
                </button>
                <button class="recent-sidebar-remove icon-button" type="button" disabled={openingRecentPath === path} aria-label={`Remove ${recentDocumentName(path)} from recent files`} title="Remove from recent history" onclick={() => onRemoveRecent(path)}>{#if phone}<Icon name="close" size={20} />{:else}<span class="recent-remove-glyph" aria-hidden="true"></span>{/if}</button>
              </div>
            {/each}
          </div>
          <button class="recent-sidebar-open" type="button" onclick={onOpenFolder}>Open Folder</button>
        </div>
      {:else}
        {#if phone}
          <div class="empty-sidebar"><span class="empty-symbol" aria-hidden="true"><Icon name="documents" size={36} /></span><p>No recent files yet.</p>{#if onOpenFile}<button type="button" onclick={onOpenFile}>Open file</button>{/if}</div>
        {:else}
          <div class="empty-sidebar"><span class="empty-symbol">⌂</span><p>Open a folder to browse its Markdown files.</p><button type="button" onclick={onOpenFolder}>Open Folder</button></div>
        {/if}
      {/if}
    {/if}
  {:else}
    <div id="left-search-panel" class="search-panel" role="tabpanel" aria-labelledby="left-search-tab" tabindex="0">
      <label for="workspace-search">Search in workspace</label>
      <div class="search-input">{#if phone}<span class="search-input-icon" aria-hidden="true"><Icon name="search" size={20} /></span>{:else}<span>⌕</span>{/if}<input id="workspace-search" value={searchQuery} oninput={(event) => onSearch(event.currentTarget.value)} placeholder="Search files and content" /></div>
      {#if !workspace}
        <div class="search-empty-state"><span class="empty-symbol" aria-hidden="true">⌕</span><p>Open a workspace to search file names and Markdown content.</p><button class="secondary-button" type="button" onclick={onOpenFolder}>Open Workspace</button></div>
      {:else if searchQuery && !searchResults.length}<p class="muted-copy">No matches yet.</p>{/if}
      {#each searchResults as result (result.documentId)}
        <button class="search-result" type="button" onclick={() => onOpenSearchResult(result)}><span class="result-icon">{#if phone}<Icon name="file" size={22} />{:else}◈{/if}</span><span><strong>{result.title}</strong><small>{result.snippet}</small></span></button>
      {/each}
    </div>
  {/if}
</aside>
