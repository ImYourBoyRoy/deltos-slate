<script lang="ts" module>
  import { recentDocumentDirectory, recentDocumentSummary, isPrivateImportPath } from '../lib/recent-documents';

  /** The last folder of a path, as people name a place. Private phone copies have none worth showing. */
  export function placeOf(path: string): string {
    if (isPrivateImportPath(path)) return 'Opened file';
    return recentDocumentDirectory(path).split('/').filter((part) => part && !/^[A-Za-z]:$/.test(part)).at(-1) ?? '';
  }
</script>

<script lang="ts">
  // What you see with nothing open: start something, or carry on with what you had.
  import type { DocumentPreview } from '../lib/ipc';
  import { layout } from '../lib/layout-policy.svelte';
  import { libraryPathKey } from '../lib/library';
  import { formatLastOpened } from '../lib/relative-time';
  import Icon from './Icon.svelte';

  interface Props {
    recent: readonly string[];
    previews: readonly DocumentPreview[];
    onNew: () => void;
    onOpenFile: () => void;
    onOpenRecent: (path: string) => void;
    onTour: () => void;
    onOpenFolder?: (() => void) | undefined;
    onOpenCloud?: (() => void) | undefined;
    onOpenLibrary?: (() => void) | undefined;
    libraryName?: string;
    onQuickNote?: (() => void) | undefined;
  }

  let { recent, previews, onNew, onOpenFile, onOpenRecent, onTour, onOpenFolder, onOpenCloud, onOpenLibrary, libraryName = 'My documents', onQuickNote }: Props = $props();

  const phone = $derived(layout.sidebarsAreDrawers);
  const cards = $derived(recent.map((path) => {
    const preview = previews.find((item) => libraryPathKey(item.path) === libraryPathKey(path));
    const { name } = recentDocumentSummary(path);
    const title = preview?.title || name;
    return {
      path,
      title,
      excerpt: preview?.missing ? 'This file has moved or been deleted.' : preview?.excerpt ?? '',
      missing: preview?.missing ?? false,
      // The file's own name, when the title does not already say it.
      about: [title === name ? '' : name, placeOf(path), formatLastOpened(preview?.modified ?? 0)].filter(Boolean).join(' · '),
    };
  }));
</script>

<section class="home" aria-labelledby="home-title">
  <div class="home-page">
    <header class="home-head">
      <img src="/deltos-slate.png" alt="" aria-hidden="true" />
      <h1 id="home-title">Deltos Slate</h1>
    </header>
    <div class="home-actions">
      <button class="primary-button" type="button" onclick={onNew}><Icon name="plus" size={18} /><span>New document</span></button>
      {#if onQuickNote}<button class="secondary-button" type="button" onclick={onQuickNote}><Icon name="edit" size={18} /><span>Quick note</span></button>{/if}
      <button class="secondary-button" type="button" onclick={onOpenFile}><Icon name="file" size={18} /><span>Open file</span></button>
      {#if onOpenLibrary}<button class="secondary-button" type="button" onclick={onOpenLibrary}><Icon name="documents" size={18} /><span>{libraryName}</span></button>{/if}
      {#if onOpenFolder}<button class="secondary-button" type="button" onclick={onOpenFolder}><Icon name="folder" size={18} /><span>Open folder</span></button>{/if}
      {#if onOpenCloud}<button class="text-link" type="button" onclick={onOpenCloud}>Open from cloud storage</button>{/if}
    </div>
    {#if cards.length}
      <section aria-labelledby="home-recent">
        <h2 id="home-recent">Recent</h2>
        <ul class="home-cards">
          {#each cards as card (card.path)}
            <li>
              <button class="home-card" class:missing={card.missing} type="button" title={phone ? undefined : card.path} onclick={() => onOpenRecent(card.path)}>
                <strong>{card.title}</strong>
                {#if card.excerpt}<span class="home-excerpt">{card.excerpt}</span>{/if}
                <small>{card.about}</small>
              </button>
            </li>
          {/each}
        </ul>
      </section>
    {:else}
      <div class="home-empty">
        <p>Write on the page as you would in any document. Everything is saved as plain Markdown that you own.</p>
        <button class="text-link" type="button" onclick={onTour}>See what a document can do</button>
      </div>
    {/if}
  </div>
</section>
