<script lang="ts">
  // ./src/components/GoogleLinkDialog.svelte
  // Get a Google document by its link. Nothing is sent before the button is pressed.
  import { untrack } from 'svelte';
  import { looksLikeGoogleLink } from '../lib/convert/google';
  import { invokeErrorMessage } from '../lib/invoke-error';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';

  interface Props {
    link: string;
    /** Name of the file that held the link, when there was one. */
    name: string;
    onFetch: (link: string) => Promise<void>;
    onClose: () => void;
  }

  let { link, name, onFetch, onClose }: Props = $props();

  let address = $state(untrack(() => link));
  let busy = $state(false);
  let error = $state('');

  // A sideways phone has no room for the whole message: bring its start into view.
  let message = $state<HTMLParagraphElement>();
  $effect(() => message?.scrollIntoView?.({ block: 'nearest' }));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    if (!looksLikeGoogleLink(address)) {
      error = 'Paste the whole address of a Google Doc, Sheet or Slides file. It starts with https://docs.google.com/.';
      return;
    }
    busy = true;
    error = '';
    try {
      await onFetch(address.trim());
    } catch (reason) {
      error = invokeErrorMessage(reason);
    } finally { busy = false; }
  }
</script>

<Dialog id="google-link-dialog" class="dlg dlg-wide" labelledby="google-link-title" describedby="google-link-about" {busy} {onClose}>
  <form class="dlg-form" novalidate onsubmit={submit}>
    <DialogHeader id="google-link-title" title={name ? `“${name}” is in Google Drive` : 'Open a Google document'} icon="link" {onClose} />
    <div class="dlg-body dlg-fields">
      <p id="google-link-about" class="dlg-text">
        {#if name}This file only points to the document. Deltos Slate can get a copy from Google.{:else}Paste the link of a Google Doc, Sheet or Slides file.{/if}
        It has to be shared with “Anyone with the link”.
      </p>
      <label>Link
        <input type="url" inputmode="url" autocomplete="off" spellcheck="false" data-autofocus={name ? undefined : true} bind:value={address} disabled={busy} aria-invalid={error ? 'true' : undefined} aria-describedby={error ? 'google-link-error' : undefined} placeholder="https://docs.google.com/document/d/…" />
      </label>
      {#if error}<p bind:this={message} id="google-link-error" class="dialog-error convert-explain" role="alert">{error}</p>{/if}
      <p class="dlg-note" role="status">{busy ? 'Getting the document from Google…' : 'The button contacts Google and downloads a copy, without signing in. The document at Google is not changed.'}</p>
    </div>
    <footer class="dlg-actions">
      <button class="secondary-button" type="button" onclick={onClose}>Cancel</button>
      <button class="primary-button" type="submit" data-autofocus={name ? true : undefined} disabled={busy}>Get it from Google</button>
    </footer>
  </form>
</Dialog>
