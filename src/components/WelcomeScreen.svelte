<script lang="ts" module>
  import { recentDocumentDirectory } from '../lib/recent-documents';

  /** The last two folders of a path as a quiet location line ("Documents › notes"). */
  export function shortLocation(path: string): string {
    const parts = recentDocumentDirectory(path).split('/').filter((part) => part && !/^[A-Za-z]:$/.test(part));
    return parts.slice(-2).join(' › ');
  }
</script>

<script lang="ts">
  // ./src/components/WelcomeScreen.svelte
  // Desktop first impression: the mark, one primary action, recents, and the
  // keyboard shortcuts as quiet text. Phones use their own welcome in
  // DocumentSurface. Recents are the only list; the sidebars stay collapsed.
  import { recentDocumentName } from '../lib/recent-documents';
  import Icon from './Icon.svelte';

  interface Props {
    recentDocuments: readonly string[];
    shortcuts: { open: string; quickOpen: string; commands: string };
    onOpenFile: () => void;
    onOpenFolder: () => void;
    onOpenRecent: (path: string) => void;
  }

  let { recentDocuments, shortcuts, onOpenFile, onOpenFolder, onOpenRecent }: Props = $props();
</script>

<section class="welcome desk-welcome" aria-labelledby="welcome-title">
  <img class="welcome-logo" src="/markdown-desktop.png" alt="" aria-hidden="true" />
  <h1 id="welcome-title">Markdown Desktop</h1>
  <div class="welcome-actions">
    <button class="primary-button" type="button" onclick={onOpenFile}>Open file</button>
    <button class="secondary-button" type="button" onclick={onOpenFolder}>Open folder</button>
  </div>
  {#if recentDocuments.length}
    <section class="welcome-recent" aria-label="Recent documents">
      <h2>Recent</h2>
      <ul class="welcome-recent-list">
        {#each recentDocuments as path (path)}
          <li>
            <button type="button" title={path} onclick={() => onOpenRecent(path)}>
              <span class="welcome-recent-icon" aria-hidden="true"><Icon name="file" size={16} /></span>
              <span class="welcome-recent-name">{recentDocumentName(path)}</span>
              <span class="welcome-recent-dir">{shortLocation(path)}</span>
            </button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  <p class="welcome-hints">
    <span><kbd>{shortcuts.open}</kbd> Open</span>
    <span><kbd>{shortcuts.quickOpen}</kbd> Quick open</span>
    <span><kbd>{shortcuts.commands}</kbd> Commands</span>
  </p>
</section>
