<script lang="ts">
  /**
   * Quiet confirmation before opening an unencrypted (http:) link from a
   * document. https, mail and phone links open directly; this only guards the
   * one case where the destination cannot be trusted to be private.
   */
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';

  let { url, onCancel, onOpen }: { url: string; onCancel: () => void; onOpen: () => void } = $props();
</script>

<Dialog id="external-link-dialog" class="dlg default-app-confirm" labelledby="external-link-title" describedby="external-link-description" onClose={onCancel}>
  <DialogHeader id="external-link-title" title="Open this link?" />
  <div class="dlg-body">
    <p id="external-link-description" class="dlg-text">This link is not encrypted (<strong>http</strong>, not https). It will open in your default browser.</p>
    <p class="dlg-note reader-link-url">{url}</p>
  </div>
  <div class="dlg-actions">
    <button type="button" class="secondary-button" data-autofocus onclick={onCancel}>Cancel</button>
    <button type="button" class="primary-button" onclick={onOpen}>Open link</button>
  </div>
</Dialog>
