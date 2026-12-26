<script module lang="ts">
  import type { FileNode } from '../lib/types';
  import { SvelteSet } from 'svelte/reactivity';

  /** Shared roving-focus / selection / expansion state for one whole tree. */
  export class FileTreeState {
    /** Folders the reader opened or closed; the rest follow the default below. */
    toggled = new SvelteSet<string>();
    /** With hundreds of files, folders start closed. */
    large = $state(false);
    isOpen(id: string, level: number): boolean {
      return (level === 1 || !this.large) !== this.toggled.has(id);
    }
    focusId = $state('');
    selectedId = $state('');
  }

  const TREE_CONTEXT = Symbol('deltos-slate-file-tree');
  const TYPEAHEAD_RESET_MS = 600;
  /** More rows than this in one tree and its folders start closed. */
  const LARGE_TREE = 300;
  /** Rows shown of one folder before "Show more"; the library is the place for the rest. */
  const FOLDER_STEP = 200;

  function moreThan(node: FileNode, limit: number): boolean {
    const queue = [node];
    let seen = 0;
    for (let next = queue.pop(); next; next = queue.pop()) {
      seen += next.children.length;
      if (seen > limit) return true;
      queue.push(...next.children);
    }
    return false;
  }
</script>

<script lang="ts">
  import { getContext, setContext } from 'svelte';
  import FileTree from './FileTree.svelte';
  import Icon from './Icon.svelte';
  import { layout } from '../lib/layout-policy.svelte';

  interface Props {
    node: FileNode;
    onOpen?: (node: FileNode) => void;
    /** Pin support: whether a file is pinned, and how to toggle it. Without `onTogglePin` rows show no star. */
    isPinned?: (node: FileNode) => boolean;
    onTogglePin?: ((node: FileNode) => void) | undefined;
    /** File management: open the actions menu for a row at a point. Without it rows have no menu. */
    onMenu?: ((node: FileNode, x: number, y: number) => void) | undefined;
    onRename?: ((node: FileNode) => void) | undefined;
    onTrash?: ((node: FileNode) => void) | undefined;
    level?: number;
  }

  let { node, onOpen = () => undefined, isPinned = () => false, onTogglePin, onMenu, onRename, onTrash, level = 1 }: Props = $props();
  const pinned = $derived(!node.isDirectory && isPinned(node));

  // The first (level 1) instance owns the tree-wide state; nested instances
  // inherit it. Context is resolved once during initialisation by design.
  const inherited = getContext<FileTreeState | undefined>(TREE_CONTEXT);
  const tree: FileTreeState = inherited ?? setContext(TREE_CONTEXT, new FileTreeState());

  let treeElement = $state<HTMLElement>();
  const rootId = $derived(level === 1 ? node.id : '');
  let typeahead = '';
  let typeaheadTimer: number | undefined;

  const phone = $derived(layout.sidebarsAreDrawers);
  let expanded = $derived(tree.isOpen(node.id, level));
  let limit = $state(FOLDER_STEP);
  $effect.pre(() => { if (level === 1) tree.large = moreThan(node, LARGE_TREE); });
  let tabbable = $derived(tree.focusId === node.id);

  $effect(() => {
    // Roving tabindex needs exactly one tab stop. A refresh can drop the node
    // that held it, so re-seat it on the root when nothing is tabbable.
    if (level !== 1 || !treeElement) return;
    void tree.focusId;
    void node;
    if (!treeElement.querySelector('[role="treeitem"][tabindex="0"]')) tree.focusId = node.id;
  });

  $effect(() => () => {
    if (typeaheadTimer !== undefined) window.clearTimeout(typeaheadTimer);
  });

  const expandedOf = (id: string) => tree.isOpen(id, id === rootId ? 1 : 2);

  function setExpanded(id: string, open: boolean) {
    if (open === expandedOf(id)) return;
    if (!tree.toggled.delete(id)) tree.toggled.add(id);
  }

  function items(): HTMLElement[] {
    return treeElement ? [...treeElement.querySelectorAll<HTMLElement>('[role="treeitem"]')] : [];
  }

  function focusItem(element: HTMLElement | undefined) {
    if (!element) return;
    tree.focusId = element.dataset.nodeId ?? tree.focusId;
    element.focus();
  }

  function levelOf(element: HTMLElement): number {
    return Number(element.getAttribute('aria-level')) || 1;
  }

  function rowFor(target: EventTarget | null): { element: HTMLElement; node: FileNode } | undefined {
    const element = target instanceof Element ? target.closest<HTMLElement>('[role="treeitem"]') : null;
    const found = element?.dataset.nodeId ? treeNodes.get(element.dataset.nodeId) : undefined;
    return element && found ? { element, node: found } : undefined;
  }

  function openMenuFor(row: { element: HTMLElement; node: FileNode }) {
    const rect = row.element.getBoundingClientRect();
    focusItem(row.element);
    onMenu?.(row.node, rect.left + 24, rect.bottom);
  }

  /** The file manager keys people already know: F2, Delete, and the menu key. */
  function handleFileKey(event: KeyboardEvent): boolean {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    const menuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    const action = menuKey ? onMenu : event.key === 'F2' ? onRename : event.key === 'Delete' ? onTrash : undefined;
    if (!plain || !action) return false;
    const row = rowFor(event.target);
    if (!row) return false;
    event.preventDefault();
    event.stopPropagation();
    if (menuKey) openMenuFor(row);
    else if (row.node.relativePath) action(row.node, 0, 0);
    return true;
  }

  function handleContextMenu(event: MouseEvent) {
    const row = onMenu ? rowFor(event.target) : undefined;
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    focusItem(row.element);
    onMenu?.(row.node, event.clientX, event.clientY);
  }

  function handleKeydown(event: KeyboardEvent) {
    // Alt+P pins or unpins the focused file (the star button is a pointer shortcut for the same action).
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'p' && onTogglePin) {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="treeitem"]') : null;
      const target = row?.dataset.nodeId ? treeNodes.get(row.dataset.nodeId) : undefined;
      if (target && !target.isDirectory) {
        event.preventDefault();
        onTogglePin(target);
      }
      return;
    }
    if (handleFileKey(event)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const current = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[role="treeitem"]')
      : null;
    if (!current || !treeElement?.contains(current)) return;
    const all = items();
    const index = all.indexOf(current);
    if (index < 0) return;
    const isFolder = current.hasAttribute('aria-expanded');
    const open = current.getAttribute('aria-expanded') === 'true';
    const id = current.dataset.nodeId ?? '';
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusItem(all[Math.min(all.length - 1, index + 1)]);
        return;
      case 'ArrowUp':
        event.preventDefault();
        focusItem(all[Math.max(0, index - 1)]);
        return;
      case 'Home':
        event.preventDefault();
        focusItem(all[0]);
        return;
      case 'End':
        event.preventDefault();
        focusItem(all[all.length - 1]);
        return;
      case 'ArrowRight':
        event.preventDefault();
        if (!isFolder) return;
        if (!open) setExpanded(id, true);
        else {
          const child = all[index + 1];
          if (child && levelOf(child) === levelOf(current) + 1) focusItem(child);
        }
        return;
      case 'ArrowLeft': {
        event.preventDefault();
        if (isFolder && open) {
          setExpanded(id, false);
          return;
        }
        const wanted = levelOf(current) - 1;
        for (let candidate = index - 1; candidate >= 0 && wanted >= 1; candidate -= 1) {
          const ancestor = all[candidate];
          if (ancestor && levelOf(ancestor) === wanted) {
            focusItem(ancestor);
            return;
          }
        }
        return;
      }
      default:
        if (event.key.length === 1 && event.key !== ' ') {
          typeahead += event.key.toLowerCase();
          if (typeaheadTimer !== undefined) window.clearTimeout(typeaheadTimer);
          typeaheadTimer = window.setTimeout(() => { typeahead = ''; typeaheadTimer = undefined; }, TYPEAHEAD_RESET_MS);
          const ordered = [...all.slice(index + (typeahead.length > 1 ? 0 : 1)), ...all.slice(0, index + 1)];
          const match = ordered.find((item) => (item.dataset.nodeName ?? '').toLowerCase().startsWith(typeahead));
          if (match) {
            event.preventDefault();
            focusItem(match);
          }
        }
    }
  }

  function handleFocusIn(event: FocusEvent) {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="treeitem"]') : null;
    if (row?.dataset.nodeId) tree.focusId = row.dataset.nodeId;
  }

  /** Node lookup by id for the whole tree (rebuilt when the root changes). */
  const treeNodes = $derived.by(() => {
    const map = new Map<string, FileNode>();
    if (level !== 1) return map;
    const visit = (item: FileNode) => {
      map.set(item.id, item);
      for (const child of item.children) visit(child);
    };
    visit(node);
    return map;
  });

  function openFile() {
    tree.selectedId = node.id;
    tree.focusId = node.id;
    onOpen(node);
  }
</script>

{#snippet rows()}
  {#if node.isDirectory}
    <button class="tree-row folder" type="button" role="treeitem" data-node-id={node.id} data-node-name={node.name} aria-level={level} aria-selected="false" aria-expanded={expanded} aria-label={`${node.name} folder`} tabindex={tabbable ? 0 : -1} onclick={() => { tree.focusId = node.id; setExpanded(node.id, !expanded); }}>
      {#if phone}
        <span class="chevron" class:open={expanded} aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
        <span class="file-icon" aria-hidden="true"><Icon name="folder" size={22} /></span>
      {:else}
        <span class="chevron" class:open={expanded} aria-hidden="true"><Icon name="chevronRight" size={14} /></span>
      {/if}
      <span class="name">{node.name}</span>
      {@render moreButton()}
    </button>
    {#if expanded}
      <div class="tree-children">
        {#each node.children.slice(0, limit) as child (child.id)}
          <FileTree node={child} {onOpen} {isPinned} {onTogglePin} {onMenu} {onRename} {onTrash} level={level + 1} />
        {/each}
        {#if node.children.length > limit}<button class="tree-row tree-more" type="button" onclick={() => { limit += FOLDER_STEP * 2; }}><span class="name">Show more ({(node.children.length - limit).toLocaleString()} left)</span></button>{/if}
      </div>
    {/if}
  {:else}
    <button class="tree-row file" type="button" role="treeitem" data-node-id={node.id} data-node-name={node.name} aria-level={level} aria-selected={tree.selectedId === node.id} aria-label={pinned ? `Open ${node.name}, pinned` : `Open ${node.name}`} title={node.relativePath} tabindex={tabbable ? 0 : -1} onclick={openFile}>
        {#if phone}<span class="file-icon" aria-hidden="true"><Icon name="file" size={22} /></span>{/if}
        <span class="name">{node.name}</span>
      {#if onTogglePin}
        <!-- Pointer shortcut only: the keyboard route is Alt+P here, the palette, or the document menu. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span class="pin-toggle" class:pinned aria-hidden="true" title={pinned ? 'Unpin from Recent (Alt+P)' : 'Pin to Recent (Alt+P)'} onclick={(event) => { event.stopPropagation(); onTogglePin(node); }}><Icon name="star" size={phone ? 18 : 14} /></span>
      {/if}
      {@render moreButton()}
      </button>
  {/if}
{/snippet}

{#snippet moreButton()}
  {#if onMenu}
    <!-- Pointer shortcut only: the keyboard route is Shift+F10 or the menu key on the row. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <span class="row-more" aria-hidden="true" title="More actions" onclick={(event) => { event.stopPropagation(); onMenu(node, event.clientX, event.clientY); }}><Icon name="more" size={phone ? 18 : 14} /></span>
  {/if}
{/snippet}

{#if level === 1}
  <!-- Focus lives on the roving treeitems; the tree element only receives their bubbled key/focus events. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_interactive_supports_focus -->
  <div class="tree-group" role="tree" aria-label="Workspace files" bind:this={treeElement} onkeydown={handleKeydown} onfocusin={handleFocusIn} oncontextmenu={handleContextMenu}>
    {@render rows()}
  </div>
{:else if node.isDirectory}
  <div class="tree-group" role="group">
    {@render rows()}
  </div>
{:else}
  {@render rows()}
{/if}
