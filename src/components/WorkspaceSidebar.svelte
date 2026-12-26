<script lang="ts">
  import type { FileNode, SearchResult, WorkspaceInfo, WorkspaceWarning } from '../lib/types';
  import { recentDocumentDirectory, recentDocumentName, recentDocumentSummary } from '../lib/recent-documents';
  import { layout } from '../lib/layout-policy.svelte';
  import FileTree from './FileTree.svelte';
  import Icon from './Icon.svelte';
  import { uniqueKeyed } from '../lib/keyed-list';
  import { loadOpenedTimes, readingKey } from '../lib/reading-store';
  import { formatLastOpened } from '../lib/relative-time';
  import { groupRecent, RECENT_SHOWN, sortTree, withDeletedLast, workspaceFilePath } from '../lib/library';
  import { library } from '../lib/library.svelte';
  import LibrarySortMenu from './LibrarySortMenu.svelte';

  // When each recent file was last opened here, from the native reading-state store.
  let openedAt = $state<Record<string, number>>({});
  $effect(() => {
    const paths = [...recentDocuments];
    let current = true;
    void loadOpenedTimes(paths).then((times) => {
      if (!current) return;
      openedAt = Object.fromEntries(paths.map((path, index) => [readingKey(path), times[index] ?? 0]));
    });
    return () => { current = false; };
  });
  const lastOpened = (path: string) => formatLastOpened(openedAt[readingKey(path)] ?? 0);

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
    onNotice,
    onFileMenu,
    onRenameFile,
    onTrashFile,
    onNewFile,
    onShowLibrary,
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
    /** Quiet confirmation for pin changes (the status line). */
    onNotice?: (message: string) => void;
    /** File management in the open workspace. */
    onFileMenu?: ((node: FileNode, x: number, y: number) => void) | undefined;
    onRenameFile?: ((node: FileNode) => void) | undefined;
    onTrashFile?: ((node: FileNode) => void) | undefined;
    onNewFile?: VoidAction | undefined;
    /** Every document in one list, for folders too large for a tree. */
    onShowLibrary?: VoidAction | undefined;
  } = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  // The tree in the reader's chosen order (the scan order is the default).
  const sortedRoot = $derived(workspace ? withDeletedLast(sortTree(workspace.root, library.prefs), workspace.library === true) : null);
  const groups = $derived(groupRecent(recentDocuments, library.pinned));
  const shownRecent = $derived(library.showAllRecent ? groups.recent : groups.recent.slice(0, RECENT_SHOWN));
  const hiddenRecent = $derived(groups.recent.length - shownRecent.length);
  const nameOf = (path: string) => (phone ? recentDocumentSummary(path).name : recentDocumentName(path));

  const isTreeFilePinned = (node: FileNode) => Boolean(workspace) && library.isPinned(workspaceFilePath(workspace!.displayPath, node.relativePath));

  async function togglePin(node: FileNode) {
    if (!workspace) return;
    const path = workspaceFilePath(workspace.displayPath, node.relativePath);
    const pin = !library.isPinned(path);
    const done = await library.setWorkspacePinned(workspace, node.relativePath, pin);
    onNotice?.(done ? (pin ? `Pinned ${node.name}` : `Unpinned ${node.name}`) : `Could not ${pin ? 'pin' : 'unpin'} ${node.name}`);
  }

  async function togglePinPath(path: string) {
    const pin = !library.isPinned(path);
    const done = await library.setPinned(path, pin);
    onNotice?.(done ? (pin ? `Pinned ${nameOf(path)}` : `Unpinned ${nameOf(path)}`) : `Could not ${pin ? 'pin' : 'unpin'} ${nameOf(path)}`);
  }
  // Without a workspace the phone drawer only has the recent list: no Search tab.
  const shownPanel = $derived(phone && !workspace ? 'files' : panel);
</script>

{#snippet recentRow(path: string, pinnedRow: boolean, exists: boolean)}
  <div class="recent-sidebar-row" class:active={path === activeDocumentPath} class:missing={!exists}>
    <button class="recent-sidebar-item" type="button" disabled={openingRecentPath === path || !exists} title={phone ? undefined : (exists ? path : `${path} (not found)`)} aria-current={path === activeDocumentPath ? 'page' : undefined} onclick={() => onOpenRecent(path)}>
      {#if phone}
        {@const summary = recentDocumentSummary(path)}
        <span class="recent-sidebar-icon" aria-hidden="true"><Icon name="file" size={24} /></span>
        <span class="recent-sidebar-copy"><strong>{summary.name}</strong>{#if !exists}<small class="recent-missing">File not found</small>{:else}{#if summary.detail}<small>{summary.detail}</small>{/if}{#if lastOpened(path)}<small class="recent-when">{lastOpened(path)}</small>{/if}{/if}</span>
      {:else}
        <span class="recent-sidebar-icon" aria-hidden="true"><Icon name="file" size={15} /></span>
        <span class="recent-sidebar-copy"><strong>{recentDocumentName(path)}</strong>{#if !exists}<small class="recent-missing">File not found</small>{:else}<small>{recentDocumentDirectory(path)}</small>{#if lastOpened(path)}<small class="recent-when">{lastOpened(path)}</small>{/if}{/if}</span>
      {/if}
    </button>
    {#if exists}
      <button class="recent-sidebar-pin icon-button" class:pinned={pinnedRow || library.isPinned(path)} type="button" aria-pressed={pinnedRow || library.isPinned(path)} disabled={openingRecentPath === path} aria-label={`${pinnedRow || library.isPinned(path) ? 'Unpin' : 'Pin'} ${nameOf(path)}`} title={pinnedRow || library.isPinned(path) ? 'Unpin' : 'Pin to the top of Recent'} onclick={() => togglePinPath(path)}><Icon name="star" size={phone ? 20 : 14} /></button>
    {/if}
    {#if pinnedRow && !exists}
      <button class="recent-sidebar-remove icon-button" type="button" aria-label={`Remove ${nameOf(path)} from pinned files`} title="Remove the pin" onclick={() => togglePinPath(path)}>{#if phone}<Icon name="close" size={20} />{:else}<Icon name="close" size={14} />{/if}</button>
    {:else if !pinnedRow}
      <button class="recent-sidebar-remove icon-button" type="button" disabled={openingRecentPath === path} aria-label={`Remove ${nameOf(path)} from recent files`} title="Remove from recent history" onclick={() => onRemoveRecent(path)}>{#if phone}<Icon name="close" size={20} />{:else}<Icon name="close" size={14} />{/if}</button>
    {/if}
  </div>
{/snippet}

<aside class="left-sidebar" aria-label="Workspace navigation">
  <div class="sidebar-tabs">
    <div class="panel-tablist" role="tablist" aria-label="Workspace panels">
      <button id="left-files-tab" class:active={shownPanel === 'files'} type="button" role="tab" aria-selected={shownPanel === 'files'} aria-controls={shownPanel === 'files' ? 'left-files-panel' : undefined} tabindex={shownPanel === 'files' ? 0 : -1} onclick={() => onPanelChange('files')} onkeydown={onTablistKeydown}>Files</button>
      {#if workspace || !phone}
      <button id="left-search-tab" class:active={shownPanel === 'search'} type="button" role="tab" aria-selected={shownPanel === 'search'} aria-controls={shownPanel === 'search' ? 'left-search-panel' : undefined} tabindex={shownPanel === 'search' ? 0 : -1} onclick={() => onPanelChange('search')} onkeydown={onTablistKeydown}>Search</button>
      {/if}
    </div>
    <button class="collapse-button panel-collapse-control" type="button" aria-label="Collapse left sidebar" aria-expanded="true" onclick={onCollapse}>{#if phone}<Icon name="close" size={24} />{:else}<Icon name="back" size={16} />{/if}</button>
  </div>
  {#if shownPanel === 'files'}
    <div id="left-files-panel" class="sidebar-heading" class:workspace-heading={Boolean(workspace)} role="tabpanel" aria-labelledby="left-files-tab" tabindex="0">
      <span class="heading-name">{workspace?.name ?? 'Recent documents'}</span>
      <span class="heading-actions">
        {#if workspace && onShowLibrary}<button type="button" aria-label="Open the library" title="Library: every document, with groups, tags and search" onclick={onShowLibrary}><Icon name="documents" size={phone ? 22 : 15} /></button>{/if}
        {#if workspace && onNewFile}<button type="button" aria-label="New document" title="New document" onclick={onNewFile}><Icon name="plus" size={phone ? 22 : 15} /></button>{/if}
        {#if workspace}<LibrarySortMenu size={phone ? 22 : 15} />{/if}
        {#if phone || workspace}<button type="button" aria-label="Refresh workspace" title="Refresh workspace" onclick={onRefresh}>{#if phone}<Icon name="refresh" size={22} />{:else}<Icon name="refresh" size={15} />{/if}</button>{/if}
      </span>
    </div>
    {#if workspace}
      {#if workspace.indexedFiles > 0}
        <div class="file-tree-shell" class:scanning={treeScanning} aria-busy={treeScanning}>
          {#if treeScanning}
            <div class="tree-scan-overlay" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>{'Looking for documents…'}</span></div>
          {/if}
          <div class="file-tree"><FileTree node={sortedRoot ?? workspace.root} onOpen={onOpenTreeNode} isPinned={isTreeFilePinned} onTogglePin={togglePin} onMenu={onFileMenu} onRename={onRenameFile} onTrash={onTrashFile} /></div>
        </div>
      {:else}
        <div class="empty-sidebar"><span class="empty-symbol" aria-hidden="true"><Icon name="documents" size={28} strokeWidth={1.5} /></span><p>{workspace.library ? 'Documents you create or keep here stay on this device, ready offline.' : `No supported Markdown files were found at depth ${scanDepth}.`}</p>{#if onNewFile}<button type="button" onclick={onNewFile}>New document</button>{/if}{#if !workspace.library}<button type="button" onclick={onOpenFolder}>Open Another Folder</button>{/if}</div>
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
      {#if recentDocuments.length || library.pinned.length}
        <div class="recent-sidebar">
          <div class="recent-sidebar-header">
            {#if phone}<div class="recent-sidebar-title">Recent files</div>{/if}
            {#if recentDocuments.length}<button class="recent-sidebar-clear" type="button" disabled={Boolean(openingRecentPath)} aria-label="Clear recent Markdown file history" title="Clear recent history" onclick={onClearRecent}>Clear</button>{/if}
          </div>
          {#if phone && onOpenFile}
            <div class="recent-sidebar-row open-file-row"><button class="recent-sidebar-item" type="button" onclick={onOpenFile}><span class="recent-sidebar-icon" aria-hidden="true"><Icon name="folder" size={24} /></span><span class="recent-sidebar-copy"><strong>Open file</strong></span></button></div>
          {/if}
          {#if groups.pinned.length}
            <div class="recent-sidebar-list recent-group-pinned" role="group" aria-label="Pinned Markdown files">
              <div class="recent-group-title" aria-hidden="true">Pinned</div>
              {#each groups.pinned as pin (pin.path)}
                {@render recentRow(pin.path, true, pin.exists)}
              {/each}
            </div>
          {/if}
          {#if shownRecent.length}
            <div class="recent-sidebar-list recent-group-recent" role="group" aria-label="Recent Markdown files">
              {#if groups.pinned.length}<div class="recent-group-title" aria-hidden="true">Recent</div>{/if}
              {#each shownRecent as path (path)}
                {@render recentRow(path, false, true)}
              {/each}
            </div>
          {/if}
          {#if hiddenRecent > 0 || library.showAllRecent && groups.recent.length > RECENT_SHOWN}
            <button class="recent-show-all" type="button" aria-expanded={library.showAllRecent} onclick={() => { library.showAllRecent = !library.showAllRecent; }}>{library.showAllRecent ? 'Show fewer' : `Show all ${groups.recent.length}`}</button>
          {/if}
          {#if !phone}<button class="recent-sidebar-open" type="button" onclick={onOpenFolder}>Open Folder</button>{/if}
        </div>
      {:else}
        {#if phone}
          <div class="empty-sidebar"><span class="empty-symbol" aria-hidden="true"><Icon name="documents" size={36} /></span><p>No recent files yet.</p>{#if onOpenFile}<button type="button" onclick={onOpenFile}>Open file</button>{/if}</div>
        {:else}
          <div class="empty-sidebar"><span class="empty-symbol" aria-hidden="true"><Icon name="folder" size={28} strokeWidth={1.5} /></span><p>Open a folder to browse its Markdown files.</p><button type="button" onclick={onOpenFolder}>Open Folder</button></div>
        {/if}
      {/if}
    {/if}
  {:else}
    <div id="left-search-panel" class="search-panel" role="tabpanel" aria-labelledby="left-search-tab" tabindex="0">
      <label for="workspace-search">{workspace?.library ? 'Search my documents' : 'Search in workspace'}</label>
      <div class="search-input">{#if phone}<span class="search-input-icon" aria-hidden="true"><Icon name="search" size={20} /></span>{:else}<span class="search-input-icon" aria-hidden="true"><Icon name="search" size={15} /></span>{/if}<input id="workspace-search" value={searchQuery} oninput={(event) => onSearch(event.currentTarget.value)} placeholder="Search files and content" /></div>
      {#if !workspace}
        <div class="search-empty-state"><span class="empty-symbol" aria-hidden="true"><Icon name="search" size={24} strokeWidth={1.5} /></span><p>Open a workspace to search file names and Markdown content.</p><button class="secondary-button" type="button" onclick={onOpenFolder}>Open Workspace</button></div>
      {:else if searchQuery && !searchResults.length}<p class="muted-copy">No matches yet.</p>{/if}
      {#each searchResults as result (result.documentId)}
        <button class="search-result" type="button" onclick={() => onOpenSearchResult(result)}><span class="result-icon"><Icon name="file" size={phone ? 22 : 15} /></span><span><strong>{result.title}</strong><small>{result.snippet}</small></span></button>
      {/each}
    </div>
  {/if}
</aside>
