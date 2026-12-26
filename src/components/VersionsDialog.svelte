<script lang="ts">
  import { deleteVersions, listVersions, readVersion, type VersionInfo } from '../lib/ipc';
  import { invokeErrorMessage } from '../lib/invoke-error';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import LiveFragment, { type LiveFragmentContext } from './LiveFragment.svelte';

  interface Props {
    documentId: string;
    title: string;
    fragments: LiveFragmentContext;
    onRestore: (source: string) => Promise<void>;
    onClose: () => void;
  }

  let { documentId, title, fragments, onRestore, onClose }: Props = $props();

  let versions = $state.raw<VersionInfo[] | null>(null);
  let chosen = $state<number>();
  let text = $state<string>();
  let error = $state('');
  let busy = $state(false);
  let confirmDelete = $state(false);

  const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

  function dayName(at: number): string {
    const start = (value: number) => new Date(value).setHours(0, 0, 0, 0);
    const days = Math.round((start(Date.now()) - start(at)) / 86_400_000);
    return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : day.format(at);
  }

  const days = $derived.by(() => {
    const groups: { name: string; items: VersionInfo[] }[] = [];
    for (const version of versions ?? []) {
      const name = dayName(version.savedAt);
      if (groups.at(-1)?.name === name) groups.at(-1)!.items.push(version);
      else groups.push({ name, items: [version] });
    }
    return groups;
  });

  async function show(savedAt: number) {
    chosen = savedAt;
    error = '';
    try {
      const source = await readVersion(documentId, savedAt);
      if (chosen === savedAt) text = source;
    } catch (failure) {
      if (chosen === savedAt) { text = undefined; error = invokeErrorMessage(failure); }
    }
  }

  async function load() {
    try {
      versions = await listVersions(documentId);
      if (versions[0]) await show(versions[0].savedAt);
    } catch (failure) {
      versions = [];
      error = invokeErrorMessage(failure);
    }
  }
  void load();

  async function restore() {
    if (text === undefined || busy) return;
    busy = true;
    try {
      await onRestore(text);
      onClose();
    } catch (failure) {
      error = invokeErrorMessage(failure);
    } finally { busy = false; }
  }

  async function removeAll() {
    if (!confirmDelete) { confirmDelete = true; return; }
    try {
      await deleteVersions(documentId);
      versions = [];
      chosen = undefined;
      text = undefined;
    } catch (failure) { error = invokeErrorMessage(failure); }
    confirmDelete = false;
  }
</script>

<Dialog id="versions-dialog" class="dlg versions-dialog" labelledby="versions-title" {onClose}>
  <DialogHeader id="versions-title" title="Earlier versions" icon="recent" {onClose} />
  <div class="dlg-body versions-body">
    {#if versions === null}
      <p class="dlg-text">Looking for earlier versions…</p>
    {:else if !versions.length}
      <p class="dlg-text">No earlier versions of “{title}” yet. As you write, Deltos Slate keeps one every few minutes for 30 days.</p>
    {:else}
      <div class="versions-list" role="listbox" aria-label="Versions">
        {#each days as group (group.name)}
          <div role="group" aria-label={group.name}>
            <span class="versions-day" aria-hidden="true">{group.name}</span>
            {#each group.items as version (version.savedAt)}
              <button type="button" role="option" aria-selected={chosen === version.savedAt} aria-label={when.format(version.savedAt)} onclick={() => void show(version.savedAt)}>{time.format(version.savedAt)}</button>
            {/each}
          </div>
        {/each}
      </div>
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrolling region has to be reachable by keyboard) -->
      <section class="versions-page" aria-label="How it looked" tabindex="0">
        {#if text !== undefined}{#key chosen}<LiveFragment initial={text} context={fragments} onRendered={() => undefined} />{/key}{/if}
      </section>
    {/if}
    {#if error}<p class="dlg-text versions-error" role="alert">{error}</p>{/if}
  </div>
  {#if versions?.length}
    <footer class="dlg-actions">
      <button class="secondary-button versions-delete" class:danger-button={confirmDelete} type="button" onclick={() => void removeAll()}>{confirmDelete ? 'Delete them all?' : 'Delete versions'}</button>
      <button class="primary-button" type="button" disabled={text === undefined || busy} onclick={() => void restore()}>Restore this version</button>
    </footer>
  {/if}
</Dialog>

<style>
  .versions-body { display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 16px; height: min(62vh, 640px); overflow: hidden; }
  .versions-body > .dlg-text { grid-column: 1 / -1; }
  .versions-list { overflow: auto; }
  .versions-day { display: block; padding: 10px 10px 4px; color: var(--text-muted); font-size: 12px; font-weight: 600; }
  .versions-list button { display: block; width: 100%; min-height: 36px; padding: 0 10px; border: 0; border-radius: 8px; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .versions-list button:hover { background: var(--hover-bg, var(--code-bg)); }
  .versions-list button[aria-selected='true'] { background: var(--accent-soft, var(--code-bg)); font-weight: 600; }
  .versions-page { overflow: auto; padding: 4px 20px; border: 1px solid var(--border); border-radius: 10px; }
  .versions-page :global(.markdown-view) { max-width: none; margin: 0; padding: 16px 0; }
  .versions-delete { margin-inline-end: auto; }
  :global(:root:is([data-layout='compact'], [data-layout='short'])) .versions-list button { min-height: 48px; }
  :global(:root[data-layout='compact']) .versions-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(96px, 30%) minmax(0, 1fr); height: 70vh; }
</style>
