<script lang="ts">
  // ./src/components/LibraryScreen.svelte
  // Every document of the open folder, for people who have hundreds or thousands:
  // places on the left (folders, groups, tags), one long list on the right, and
  // actions on as many documents as are selected. Loaded the first time it opens.
  import { onMount, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { readBrowserSetting, writeBrowserSetting } from '../lib/browser-settings';
  import type { FileActions } from '../lib/file-actions.svelte';
  import { invokeErrorMessage } from '../lib/invoke-error';
  import { changeGroups, listLibrary, matchLibrary, onAppEvent } from '../lib/ipc';
  import { layout } from '../lib/layout-policy.svelte';
  import { libraryPathKey, RECENTLY_DELETED, workspaceFilePath } from '../lib/library';
  import { library } from '../lib/library.svelte';
  import {
    displayTitle, folderOf, folderRows, inPlace, isDeleted, nameOf, rowExcerpt, rowsOf, samePlace, searchFiles, selectionAfter, sizeLabel, sortFiles, tagCounts,
    type GroupChange, type LibraryFile, type LibraryListing, type LibraryRow, type ManagerSort, type Place,
  } from '../lib/library-manager';
  import { formatLastOpened } from '../lib/relative-time';
  import type { WorkspaceInfo } from '../lib/types';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import FileMenu from './FileMenu.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import WindowedList from './WindowedList.svelte';

  interface Props {
    workspace: WorkspaceInfo;
    actions: FileActions;
    /** Extension for a new note: the person's usual document type. */
    noteType: string;
    /** "Show in Explorer", in this system's words. */
    revealLabel: string;
    onOpen: (relativePath: string) => void;
    onNotice: (message: string) => void;
    onOpenFolder?: (() => void) | undefined;
    /** Settings > Backup and sync. */
    onBackup?: (() => void) | undefined;
    onClose: () => void;
  }

  let { workspace, actions, noteType, revealLabel, onOpen, onNotice, onOpenFolder, onBackup, onClose }: Props = $props();

  const EMPTY: LibraryListing = { files: [], folders: [], groups: [], groupsError: '', truncated: false, indexing: true };
  const SORT_KEY = 'markdown-native-library-sort';
  const TAGS_SHOWN = 12;

  let listing = $state.raw<LibraryListing>(EMPTY);
  let loaded = $state(false);
  let problem = $state('');
  let place = $state.raw<Place>({ kind: 'all' });
  let query = $state('');
  let textMatches = $state.raw<ReadonlySet<string>>(new Set());
  const [savedSort, savedDirection] = (readBrowserSetting(SORT_KEY) ?? 'modified:desc').split(':');
  let sort = $state<ManagerSort>(savedSort === 'name' || savedSort === 'size' ? savedSort : 'modified');
  let ascending = $state(savedDirection === 'asc');
  let selected = $state.raw<ReadonlySet<string>>(new Set());
  let selecting = $state(false);
  let anchor = '';
  const openFolders = new SvelteSet<string>();
  let allTags = $state(false);
  let placesOpen = $state(false);
  let ask = $state.raw<
    | { kind: 'move' | 'group'; paths: string[] }
    | { kind: 'delete'; paths: string[] }
    | { kind: 'new-group'; paths: string[] }
    | { kind: 'rename-group'; id: string }
    | { kind: 'delete-group'; id: string }
    | { kind: 'new-folder'; paths: string[] }
    | null
  >(null);
  let askName = $state('');
  let askFilter = $state('');
  let askError = $state('');
  let working = $state(false);
  let searchBox = $state<HTMLInputElement>();
  let page = $state<HTMLElement>();

  /** The app's own documents, where deleting means "Recently deleted". */
  const own = $derived(Boolean(workspace.library));
  const phone = $derived(layout.sidebarsAreDrawers);
  const pinned = $derived.by(() => {
    if (!library.pinned.length) return new Set<string>();
    const keys = new Set(library.pinned.map((pin) => libraryPathKey(pin.path)));
    return new Set(listing.files.filter((file) => keys.has(libraryPathKey(workspaceFilePath(workspace.displayPath, file.relativePath)))).map((file) => file.relativePath));
  });
  const all = $derived(inPlace(listing.files, { kind: 'all' }, listing.groups, pinned, own));
  const allFolders = $derived(folderRows(listing.folders, listing.files, openFolders));
  const folders = $derived(own ? allFolders.filter((folder) => !isDeleted(folder.path)) : allFolders);
  const binCount = $derived(own ? (allFolders.find((folder) => folder.path === RECENTLY_DELETED)?.count ?? 0) : 0);
  const tags = $derived(tagCounts(listing.files));
  const existing = $derived(new Set(all.map((file) => file.relativePath)));
  const groups = $derived(listing.groups.map((group) => ({ ...group, count: group.files.filter((path) => existing.has(path)).length }))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' })));
  const ungrouped = $derived(listing.groups.length ? inPlace(listing.files, { kind: 'ungrouped' }, listing.groups, pinned, own).length : 0);
  const here = $derived(inPlace(listing.files, place, listing.groups, pinned, own));
  const shown = $derived(sortFiles(searchFiles(here, query, textMatches), sort, ascending));
  const rows = $derived(rowsOf(shown, sort === 'modified'));
  const inBin = $derived(workspace.library && place.kind === 'folder' && isDeleted(place.path));
  const chosen = $derived(selected.size);
  const placeName = $derived.by(() => {
    switch (place.kind) {
      case 'all': return 'All documents';
      case 'pinned': return 'Pinned';
      case 'ungrouped': return 'Not in a group';
      case 'folder': return nameOf(place.path);
      case 'tag': return `#${place.tag}`;
      case 'group': { const id = place.id; return groups.find((group) => group.id === id)?.name ?? 'Group'; }
    }
  });

  let generation = 0;
  async function load() {
    const mine = ++generation;
    try {
      const next = await listLibrary(workspace.id);
      if (mine !== generation) return;
      listing = next;
      problem = next.groupsError;
      const known = new Set(next.files.map((file) => file.relativePath));
      if ([...selected].some((path) => !known.has(path))) selected = new Set([...selected].filter((path) => known.has(path)));
      if ((place.kind === 'group' && !next.groups.some((group) => place.kind === 'group' && group.id === place.id))
        || (place.kind === 'folder' && !next.folders.some((path) => place.kind === 'folder' && path === place.path))) place = { kind: 'all' };
    } catch (error) {
      if (mine === generation) problem = invokeErrorMessage(error);
    } finally {
      if (mine === generation) loaded = true;
    }
  }

  // A new scan (a file came, went or changed) brings a new workspace object.
  $effect(() => {
    void workspace;
    untrack(() => void load());
  });
  onMount(() => {
    const stops = [onAppEvent<{ workspaceId: string }>('workspace-indexed', ({ workspaceId }) => { if (workspaceId === workspace.id) void load(); })];
    return () => { for (const stop of stops) void stop.then((off) => off()); };
  });

  // Names answer at once; the words inside documents a moment later.
  $effect(() => {
    const text = query.trim();
    void listing;
    if (!text) { textMatches = new Set(); return; }
    let current = true;
    const timer = setTimeout(() => {
      matchLibrary(workspace.id, text).then((found) => { if (current) textMatches = new Set(found); }, () => undefined);
    }, 160);
    return () => { current = false; clearTimeout(timer); };
  });

  function go(next: Place) {
    place = next;
    placesOpen = false;
    clearSelection();
    page?.scrollTo({ top: 0 });
  }

  /** The same menu a row of the file tree has. */
  function showMenu(relativePath: string, isDirectory: boolean, x: number, y: number) {
    actions.menu = { node: { id: relativePath, name: nameOf(relativePath), relativePath, isDirectory, children: [] }, x, y };
  }

  function menuFrom(event: MouseEvent, relativePath: string, isDirectory: boolean) {
    event.preventDefault();
    // A long press on a phone's document row selects it instead.
    if (phone && !isDirectory) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    showMenu(relativePath, isDirectory, event.clientX || box.left + 40, event.clientY || box.bottom - 8);
  }

  function clearSelection() {
    selected = new Set();
    selecting = false;
    anchor = '';
  }

  function toggle(path: string, range = false) {
    selected = selectionAfter(selected, shown, path, anchor, range);
    anchor = path;
    selecting = selected.size > 0;
  }

  let suppressClick = false;
  function rowClick(event: MouseEvent, file: LibraryFile) {
    if (suppressClick) { suppressClick = false; return; }
    if (selecting || event.ctrlKey || event.metaKey || event.shiftKey) toggle(file.relativePath, event.shiftKey);
    else open(file.relativePath);
  }

  function open(path: string) {
    onClose();
    onOpen(path);
  }

  function setSort(value: string) {
    const [next, direction] = value.split(':');
    sort = next as ManagerSort;
    ascending = direction === 'asc';
    writeBrowserSetting(SORT_KEY, value);
  }

  async function newNote() {
    const folder = place.kind === 'folder' && !inBin ? place.path : '';
    const group = place.kind === 'group' ? place.id : '';
    onClose();
    const made = await actions.createNow('', noteType, folder);
    if (made && group) await changeGroups(workspace.id, { kind: 'add', id: group, files: [made] }).catch((error: unknown) => onNotice(invokeErrorMessage(error)));
  }

  function openAsk(next: NonNullable<typeof ask>, name = '') {
    askName = name;
    askFilter = '';
    askError = '';
    ask = next;
  }

  /** Run one change; a refusal stays in the small dialog that asked for it. */
  async function run(work: () => Promise<string>) {
    if (working) return;
    working = true;
    askError = '';
    try {
      const message = await work();
      ask = null;
      if (message) onNotice(message);
      await load();
    } catch (error) {
      askError = invokeErrorMessage(error);
      if (!ask) onNotice(askError);
    } finally {
      working = false;
    }
  }

  const documents = (count: number) => `${count.toLocaleString()} document${count === 1 ? '' : 's'}`;

  function group(change: GroupChange, message = '') {
    return run(async () => {
      listing = { ...listing, groups: await changeGroups(workspace.id, change) };
      return message;
    });
  }

  function addTo(id: string, paths: string[]) {
    void group({ kind: 'add', id, files: paths }, `Added ${documents(paths.length)} to ${groups.find((entry) => entry.id === id)?.name ?? 'the group'}`).then(clearSelection);
  }

  function moveTo(folder: string, paths: string[]) {
    void run(async () => {
      const message = await actions.moveMany(paths, folder);
      clearSelection();
      return message;
    });
  }

  function submitAsk(event: SubmitEvent) {
    event.preventDefault();
    const name = askName.trim();
    if (!ask) return;
    if (ask.kind === 'new-group') {
      const { paths } = ask;
      void group({ kind: 'create', name, files: paths }, paths.length ? `Added ${documents(paths.length)} to ${name}` : '').then(() => {
        if (askError) return;
        clearSelection();
        const made = listing.groups.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
        if (made) go({ kind: 'group', id: made.id });
      });
    } else if (ask.kind === 'rename-group') void group({ kind: 'rename', id: ask.id, name });
    else if (ask.kind === 'new-folder' && ask.paths.length) moveTo(name, ask.paths);
    else if (ask.kind === 'new-folder') {
      const parent = place.kind === 'folder' && !inBin ? place.path : '';
      const folder = parent ? `${parent}/${name}` : name;
      void run(async () => {
        const made = await actions.createFolder(folder);
        if (parent) openFolders.add(parent);
        await load();
        go({ kind: 'folder', path: made });
        return '';
      });
    }
  }

  function remove(paths: string[]) {
    void run(async () => {
      const message = await actions.trashMany(paths);
      clearSelection();
      return message;
    });
  }

  function keydown(event: KeyboardEvent) {
    if (ask || actions.menu) return;
    const typing = event.target instanceof HTMLInputElement && event.target.type !== 'checkbox';
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      searchBox?.focus();
    } else if (typing) {
      if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); query = ''; }
    } else if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      selectAll();
    } else if (event.key === 'Escape' && chosen) {
      event.preventDefault();
      event.stopPropagation();
      clearSelection();
    } else if (event.key === 'Delete' && chosen) {
      event.preventDefault();
      openAsk({ kind: 'delete', paths: [...selected] });
    }
  }

  function selectAll() {
    selected = new Set(shown.map((file) => file.relativePath));
    selecting = selected.size > 0;
  }

  // ---- Press and hold selects on a phone; dragging rows onto a place moves them with a mouse.
  let hold: ReturnType<typeof setTimeout> | undefined;
  let drag = $state<{ paths: string[]; x: number; y: number; over: string } | null>(null);
  let start: { x: number; y: number; path: string } | null = null;

  function rowPress(event: PointerEvent, file: LibraryFile) {
    suppressClick = false;
    if (event.pointerType === 'mouse') {
      if (event.button === 0) start = { x: event.clientX, y: event.clientY, path: file.relativePath };
      return;
    }
    clearTimeout(hold);
    hold = setTimeout(() => {
      suppressClick = true;
      toggle(file.relativePath);
      navigator.vibrate?.(12);
    }, 420);
  }

  const dragTitle = $derived.by(() => { const path = drag?.paths[0]; const file = listing.files.find((entry) => entry.relativePath === path); return file ? displayTitle(file) : ''; });
  const dropAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]')?.dataset.drop ?? '';

  function pointerMove(event: PointerEvent) {
    if (!start) return;
    if (!drag && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
    if (!drag && !selected.has(start.path)) clearSelection();
    drag = { paths: selected.has(start.path) ? [...selected] : [start.path], x: event.clientX, y: event.clientY, over: dropAt(event.clientX, event.clientY) };
  }

  function pointerEnd(event: PointerEvent) {
    clearTimeout(hold);
    start = null;
    const dropped = drag;
    drag = null;
    if (!dropped || event.type === 'pointercancel') return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (dropped.over.startsWith('folder:')) moveTo(dropped.over.slice(7), dropped.paths);
    else if (dropped.over.startsWith('group:')) addTo(dropped.over.slice(6), dropped.paths);
  }

  const askFolders = $derived(listing.folders.filter((path) => !(workspace.library && isDeleted(path)) && path.toLowerCase().includes(askFilter.trim().toLowerCase())));
  const askGroups = $derived(groups.filter((entry) => entry.name.toLowerCase().includes(askFilter.trim().toLowerCase())));
</script>

<svelte:window onpointermove={pointerMove} onpointerup={pointerEnd} onpointercancel={pointerEnd} />

{#snippet placeRow(target: Place, icon: IconName, label: string, count: number, drop = '')}
  <button class="lib-place" type="button" aria-current={samePlace(place, target) ? 'page' : undefined} data-drop={drop || undefined} class:dropping={drop !== '' && drag?.over === drop} onclick={() => go(target)}>
    <Icon name={icon} size={18} /><span class="lib-place-name">{label}</span><span class="lib-count">{count.toLocaleString()}</span>
  </button>
{/snippet}

{#snippet fileRow(row: LibraryRow)}
  {#if row.kind === 'heading'}
    <h3 class="lib-date">{row.label}</h3>
  {:else}
    {@const file = row.file}
    {@const path = file.relativePath}
    {@const on = selected.has(path)}
    {@const excerpt = rowExcerpt(file)}
    <div class="lib-row" class:selected={on} class:selecting>
      <button class="lib-open" type="button" aria-pressed={selecting ? on : undefined} onpointerdown={(event) => rowPress(event, file)} onclick={(event) => rowClick(event, file)} oncontextmenu={(event) => menuFrom(event, path, false)}>
        <span class="lib-title">{displayTitle(file)}{#if pinned.has(path)}<Icon name="star" size={13} />{/if}</span>
        {#if excerpt}<span class="lib-excerpt">{excerpt}</span>{/if}
        <span class="lib-meta">
          <span>{formatLastOpened(file.modified)}</span>
          {#if folderOf(path)}<span class="lib-where"><Icon name="folder" size={12} />{folderOf(path).replaceAll('/', ' › ')}</span>{/if}
          {#if sort === 'size'}<span>{sizeLabel(file.size)}</span>{/if}
          {#each file.tags.slice(0, 3) as tag (tag)}<span class="lib-tag">#{tag}</span>{/each}
        </span>
      </button>
      <label class="lib-check"><input type="checkbox" checked={on} aria-label={`Select ${displayTitle(file)}`} onclick={(event) => { event.stopPropagation(); toggle(path, event.shiftKey); }} /></label>
    </div>
  {/if}
{/snippet}

<Dialog id="library-screen" class="library-screen" labelledby="library-title" onClose={onClose}>
  <!-- Shortcuts for the whole screen; every action also has a button. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="lib-frame" class:places-open={placesOpen} class:dragging={drag !== null} onkeydown={keydown}>
    <nav class="lib-places" aria-label="Places">
      <h2 id="library-title" class="lib-library-name">{workspace.library ? 'My documents' : workspace.name}</h2>
      <div class="lib-places-scroll">
        {@render placeRow({ kind: 'all' }, 'documents', 'All documents', all.length)}
        {#if pinned.size}{@render placeRow({ kind: 'pinned' }, 'star', 'Pinned', pinned.size)}{/if}

        <div class="lib-section"><h3>Groups</h3><button class="lib-add" type="button" aria-label="New group" title="New group" onclick={() => openAsk({ kind: 'new-group', paths: [] })}><Icon name="plus" size={16} /></button></div>
        {#each groups as entry (entry.id)}{@render placeRow({ kind: 'group', id: entry.id }, 'bookmark', entry.name, entry.count, `group:${entry.id}`)}{:else}
          <p class="lib-hint">A group collects documents from any folder without moving them.</p>
        {/each}
        {#if groups.length}{@render placeRow({ kind: 'ungrouped' }, 'minus', 'Not in a group', ungrouped)}{/if}

        <div class="lib-section"><h3>Folders</h3><button class="lib-add" type="button" aria-label={place.kind === 'folder' && !inBin ? `New folder in ${nameOf(place.path)}` : 'New folder'} title="New folder" onclick={() => openAsk({ kind: 'new-folder', paths: [] })}><Icon name="plus" size={16} /></button></div>
        {#each folders as folder (folder.path)}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="lib-folder" style:--depth={folder.depth} oncontextmenu={(event) => menuFrom(event, folder.path, true)}>
            {#if folder.hasChildren}
              <button class="lib-twist" type="button" aria-expanded={openFolders.has(folder.path)} aria-label={`Folders in ${folder.name}`} onclick={() => { if (!openFolders.delete(folder.path)) openFolders.add(folder.path); }}><Icon name={openFolders.has(folder.path) ? 'chevronDown' : 'chevronRight'} size={14} /></button>
            {/if}
            {@render placeRow({ kind: 'folder', path: folder.path }, 'folder', folder.name, folder.count, `folder:${folder.path}`)}
          </div>
        {:else}<p class="lib-hint">No folders yet.</p>{/each}

        {#if tags.length}
          <div class="lib-section"><h3>Tags</h3></div>
          <div class="lib-tags">
            {#each allTags ? tags : tags.slice(0, TAGS_SHOWN) as entry (entry.tag)}
              <button class="lib-chip" type="button" aria-current={samePlace(place, { kind: 'tag', tag: entry.tag }) ? 'page' : undefined} onclick={() => go({ kind: 'tag', tag: entry.tag })}>#{entry.tag} <span>{entry.count}</span></button>
            {/each}
            {#if tags.length > TAGS_SHOWN}<button class="lib-chip" type="button" onclick={() => { allTags = !allTags; }}>{allTags ? 'Fewer' : `${tags.length - TAGS_SHOWN} more`}</button>{/if}
          </div>
        {/if}
        {#if binCount}<div class="lib-bin">{@render placeRow({ kind: 'folder', path: RECENTLY_DELETED }, 'trash', RECENTLY_DELETED, binCount)}</div>{/if}
        {#if onBackup}<button class="lib-place lib-other" type="button" onclick={() => { onClose(); onBackup(); }}><Icon name="save" size={18} /><span class="lib-place-name">Backup and sync…</span></button>{/if}
      </div>
      {#if onOpenFolder}<button class="lib-place lib-other" type="button" onclick={() => { onClose(); onOpenFolder(); }}><Icon name="folder" size={18} /><span class="lib-place-name">Open another folder…</span></button>{/if}
    </nav>
    {#if placesOpen}<button class="lib-scrim" type="button" tabindex="-1" aria-label="Close places" onclick={() => { placesOpen = false; }}></button>{/if}

    <section class="lib-main" aria-label={placeName}>
      <header class="lib-head">
        {#if chosen}
          <button class="lib-icon" type="button" aria-label="Clear selection" title="Clear selection" onclick={clearSelection}><Icon name="close" size={20} /></button>
          <strong class="lib-chosen" aria-live="polite">{chosen.toLocaleString()} selected</strong>
          {#if chosen < shown.length}<button class="lib-text" type="button" onclick={selectAll}>Select all {shown.length.toLocaleString()}</button>{/if}
          <span class="lib-gap"></span>
          {#if chosen === 1}{@const only = [...selected][0] ?? ''}<button class="lib-action" type="button" aria-label="More actions" aria-haspopup="menu" onclick={(event) => { const box = event.currentTarget.getBoundingClientRect(); showMenu(only, false, box.left, box.bottom + 4); }}><Icon name="more" size={18} /><span>More</span></button>{/if}
          {#if inBin}
            <button class="lib-action" type="button" onclick={() => moveTo('', [...selected])}><Icon name="undo" size={18} /><span>Restore</span></button>
          {:else}
            <button class="lib-action" type="button" onclick={() => openAsk({ kind: 'move', paths: [...selected] })}><Icon name="folder" size={18} /><span>Move</span></button>
            <button class="lib-action" type="button" onclick={() => openAsk({ kind: 'group', paths: [...selected] })}><Icon name="bookmark" size={18} /><span>Group</span></button>
            {#if place.kind === 'group'}{@const id = place.id}<button class="lib-action" type="button" onclick={() => void group({ kind: 'remove', id, files: [...selected] }).then(clearSelection)}><Icon name="minus" size={18} /><span>Ungroup</span></button>{/if}
          {/if}
          <button class="lib-action danger" type="button" onclick={() => openAsk({ kind: 'delete', paths: [...selected] })}><Icon name="trash" size={18} /><span>Delete</span></button>
        {:else}
          <button class="lib-icon lib-menu" type="button" aria-label="Folders, groups and tags" aria-expanded={placesOpen} onclick={() => { placesOpen = true; }}><Icon name="sidebarLeft" size={22} /></button>
          <div class="lib-search">
            <Icon name="search" size={18} />
            <input bind:this={searchBox} bind:value={query} type="search" placeholder={place.kind === 'all' ? 'Search all documents' : `Search ${placeName}`} aria-label="Search documents" autocomplete="off" spellcheck="false" data-autofocus={phone ? undefined : ''} />
            {#if query}<button class="lib-icon lib-clear" type="button" aria-label="Clear search" onclick={() => { query = ''; searchBox?.focus(); }}><Icon name="close" size={16} /></button>{/if}
          </div>
          <button class="primary-button lib-new" type="button" aria-label="New note" onclick={() => void newNote()}><Icon name="plus" size={18} /><span>New note</span></button>
          <button class="lib-icon" type="button" aria-label="Close library" title="Close" onclick={onClose}><Icon name="close" size={20} /></button>
        {/if}
      </header>
      <div class="lib-bar">
        <h2 class="lib-place-title">{placeName}</h2>
        <span class="lib-total" aria-live="polite">{loaded ? documents(shown.length) : 'Loading…'}{listing.indexing && loaded ? ' · reading new documents…' : ''}</span>
        {#if place.kind === 'group'}{@const id = place.id}
          <button class="lib-icon" type="button" aria-label={`Rename group ${placeName}`} title="Rename group" onclick={() => openAsk({ kind: 'rename-group', id }, placeName)}><Icon name="edit" size={16} /></button>
          <button class="lib-icon" type="button" aria-label={`Delete group ${placeName}`} title="Delete group" onclick={() => openAsk({ kind: 'delete-group', id })}><Icon name="trash" size={16} /></button>
        {/if}
        <span class="lib-gap"></span>
        <select class="lib-sort" aria-label="Sort by" value={`${sort}:${ascending ? 'asc' : 'desc'}`} onchange={(event) => setSort(event.currentTarget.value)}>
          <option value="modified:desc">Newest first</option>
          <option value="modified:asc">Oldest first</option>
          <option value="name:asc">Name, A to Z</option>
          <option value="name:desc">Name, Z to A</option>
          <option value="size:desc">Largest first</option>
        </select>
      </div>
      {#if problem}<p class="lib-problem" role="alert">{problem}</p>{/if}
      {#if listing.truncated}<p class="lib-problem">Only the first 50,000 documents are listed.</p>{/if}
      <div class="lib-list" bind:this={page}>
        {#key `${JSON.stringify(place)}${sort}${ascending}`}
          <WindowedList items={rows} itemKey={(row) => row.id} row={fileRow} label={placeName} threshold={80} estimate={phone ? 92 : 78} />
        {/key}
        {#if loaded && !shown.length}
          <div class="lib-empty">
            {#if query}<p>Nothing here matches “{query}”.</p>{#if place.kind !== 'all'}<button class="secondary-button" type="button" onclick={() => { place = { kind: 'all' }; }}>Search all documents</button>{/if}
            {:else if inBin}<p>Nothing has been deleted.</p>
            {:else if place.kind === 'group'}<p>This group is empty. Select documents and choose Group, or drag them here.</p>
            {:else}<p>No documents here yet.</p><button class="secondary-button" type="button" onclick={() => void newNote()}>New note</button>{/if}
          </div>
        {/if}
      </div>
    </section>
    {#if actions.menu}
      {@const menu = actions.menu}
      {#key menu}
        <FileMenu
          node={menu.node}
          x={menu.x}
          y={menu.y}
          {actions}
          {revealLabel}
          pinned={pinned.has(menu.node.relativePath)}
          onOpen={(node) => open(node.relativePath)}
          onTogglePin={(node) => void library.setWorkspacePinned(workspace, node.relativePath, !pinned.has(node.relativePath))}
        />
      {/key}
    {/if}
    {#if drag}<div class="lib-drag" aria-hidden="true" style={`transform: translate(${drag.x + 12}px, ${drag.y + 12}px)`}>{drag.paths.length === 1 ? dragTitle : documents(drag.paths.length)}</div>{/if}
  </div>
</Dialog>

{#if ask}
  {#if ask.kind === 'move' || ask.kind === 'group'}
    {@const { kind, paths } = ask}
    <Dialog id="library-pick" class="dlg" labelledby="library-pick-title" busy={working} onClose={() => { ask = null; }}>
      <DialogHeader id="library-pick-title" title={kind === 'move' ? `Move ${documents(paths.length)} to` : `Add ${documents(paths.length)} to`} onClose={() => { ask = null; }} />
      <div class="dlg-body dlg-fields">
        {#if (kind === 'move' ? listing.folders : groups).length > 8}<input type="search" aria-label="Filter" placeholder={kind === 'move' ? 'Find a folder' : 'Find a group'} bind:value={askFilter} data-autofocus />{/if}
        <ul class="lib-pick">
          {#if kind === 'move'}
            {#if !askFilter}<li><button type="button" disabled={working} onclick={() => moveTo('', paths)}><Icon name="documents" size={18} /><span>Top of {workspace.library ? 'My documents' : workspace.name}</span></button></li>{/if}
            {#each askFolders.slice(0, 200) as path (path)}<li><button type="button" disabled={working} onclick={() => moveTo(path, paths)}><Icon name="folder" size={18} /><span>{path.replaceAll('/', ' › ')}</span></button></li>{/each}
            <li><button type="button" disabled={working} onclick={() => openAsk({ kind: 'new-folder', paths }, askFilter.trim())}><Icon name="plus" size={18} /><span>New folder…</span></button></li>
          {:else}
            {#each askGroups as entry (entry.id)}<li><button type="button" disabled={working} onclick={() => addTo(entry.id, paths)}><Icon name="bookmark" size={18} /><span>{entry.name}</span></button></li>{/each}
            <li><button type="button" disabled={working} onclick={() => openAsk({ kind: 'new-group', paths }, askFilter.trim())}><Icon name="plus" size={18} /><span>New group…</span></button></li>
          {/if}
        </ul>
        {#if kind === 'move'}<p class="dlg-note">Links between your documents keep working.</p>{/if}
        {#if askError}<p class="dialog-error" role="alert">{askError}</p>{/if}
      </div>
      <div class="dlg-actions"><button type="button" class="secondary-button" disabled={working} onclick={() => { ask = null; }}>{working ? 'Working…' : 'Cancel'}</button></div>
    </Dialog>
  {:else if ask.kind === 'delete' || ask.kind === 'delete-group'}
    {@const target = ask}
    <Dialog id="library-delete" role="alertdialog" class="dlg" labelledby="library-delete-title" describedby="library-delete-text" busy={working} onClose={() => { ask = null; }}>
      <DialogHeader id="library-delete-title" title={target.kind === 'delete-group' ? `Delete the group ${placeName}?` : `Delete ${documents(target.paths.length)}${inBin ? ' forever' : ''}?`} />
      <div class="dlg-body">
        <p id="library-delete-text" class="dlg-text">{target.kind === 'delete-group' ? 'The documents in it stay where they are.' : inBin ? 'This cannot be undone.' : workspace.library ? 'They move to “Recently deleted”, where you can restore them.' : 'You can restore them from your computer’s trash.'}</p>
        {#if askError}<p class="dialog-error" role="alert">{askError}</p>{/if}
      </div>
      <div class="dlg-actions">
        <button type="button" class="secondary-button" data-autofocus disabled={working} onclick={() => { ask = null; }}>Cancel</button>
        <button type="button" class="secondary-button danger-button" disabled={working} onclick={() => { if (target.kind === 'delete') remove(target.paths); else void group({ kind: 'delete', id: target.id }).then(() => go({ kind: 'all' })); }}>{working ? 'Deleting…' : 'Delete'}</button>
      </div>
    </Dialog>
  {:else}
    {@const kind = ask.kind}
    <Dialog id="library-name" class="dlg" labelledby="library-name-title" busy={working} onClose={() => { ask = null; }}>
      <DialogHeader id="library-name-title" title={kind === 'new-group' ? 'New group' : kind === 'rename-group' ? 'Rename group' : place.kind === 'folder' && !inBin && ask.kind === 'new-folder' && !ask.paths.length ? `New folder in ${placeName}` : 'New folder'} />
      <form class="dlg-form" onsubmit={submitAsk}>
        <div class="dlg-body dlg-fields">
          <label>Name<input bind:value={askName} required maxlength="80" data-autofocus autocomplete="off" /></label>
          {#if askError}<p class="dialog-error" role="alert">{askError}</p>{/if}
        </div>
        <div class="dlg-actions">
          <button type="button" class="secondary-button" disabled={working} onclick={() => { ask = null; }}>Cancel</button>
          <button type="submit" class="primary-button" disabled={working || !askName.trim()}>{kind === 'rename-group' ? 'Rename' : 'Create'}</button>
        </div>
      </form>
    </Dialog>
  {/if}
{/if}
