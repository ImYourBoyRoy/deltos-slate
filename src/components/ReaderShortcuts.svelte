<script lang="ts">
  /**
   * Documents the single-key reader shortcuts (WCAG 2.1.4 asks that character
   * shortcuts be discoverable and switchable). Rendered once from the shell
   * while `reader.shortcutsOpen` is true.
   */
  import { READER_SHORTCUTS } from '../lib/reader-keys';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';

  let { onClose, onOpenSettings }: { onClose: () => void; onOpenSettings?: () => void } = $props();
</script>

<Dialog id="reader-shortcuts-dialog" class="settings-modal reader-shortcuts" labelledby="reader-shortcuts-title" {onClose}>
  <div class="settings-header">
    <h2 id="reader-shortcuts-title">Keyboard shortcuts</h2>
    <button class="icon-button" type="button" aria-label="Close keyboard shortcuts" data-autofocus onclick={onClose}><Icon name="close" size={16} /></button>
  </div>
  <div class="reader-shortcuts-body">
    <p>In the reading view, with no text field or button focused:</p>
    <dl class="reader-shortcut-list">
      {#each READER_SHORTCUTS as shortcut (shortcut.action)}
        <div>
          <dt>{shortcut.label}</dt>
          <dd>{#each shortcut.keys as keys, index (keys)}{#if index > 0} or {/if}{#each keys.split(' ') as key, keyIndex (keyIndex)}<kbd>{key}</kbd>{/each}{/each}</dd>
        </div>
      {/each}
    </dl>
    <p class="reader-shortcuts-note">They stop while you type or edit. {#if onOpenSettings}<button class="link-button" type="button" onclick={onOpenSettings}>Turn them off in Settings</button>{:else}You can turn them off in Settings.{/if}</p>
  </div>
</Dialog>
