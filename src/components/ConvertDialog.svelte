<script lang="ts">
  // ./src/components/ConvertDialog.svelte
  // A document of another app, shown as a page, with what to do with it.
  import { onMount } from 'svelte';
  import { invokeErrorMessage } from '../lib/invoke-error';
  import type { ConvertedInfo } from '../lib/ipc';
  import type { MarkdownProfile } from '../lib/types';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import LiveFragment from './LiveFragment.svelte';

  interface Props {
    phone: boolean;
    profile: MarkdownProfile;
    allowRemoteImages: boolean;
    /** Resolves to nothing when something else takes over from this dialog. */
    load: () => Promise<ConvertedInfo | undefined>;
    render: (markdown: string, documentId: string) => Promise<string>;
    /** Resolves without closing the dialog when the user cancelled. */
    onSave: (format: 'slate' | 'md') => Promise<void>;
    onRead: () => void;
    onClose: () => void;
  }

  let { phone, profile, allowRemoteImages, load, render, onSave, onRead, onClose }: Props = $props();

  /** The start of a long document is enough to judge it by. */
  const PREVIEW_LENGTH = 200_000;

  let info = $state.raw<ConvertedInfo>();
  let failed = $state('');
  let error = $state('');
  let saving = $state(false);
  let saveButton = $state<HTMLButtonElement>();

  const preview = $derived.by(() => {
    const text = info?.markdown ?? '';
    if (text.length <= PREVIEW_LENGTH) return text;
    return text.slice(0, text.lastIndexOf('\n', PREVIEW_LENGTH) + 1 || PREVIEW_LENGTH);
  });

  onMount(() => { void load().then((result) => { info = result; }, (reason: unknown) => { failed = invokeErrorMessage(reason); }); });
  $effect(() => saveButton?.focus());

  async function save(format: 'slate' | 'md') {
    if (saving) return;
    saving = true;
    error = '';
    try {
      await onSave(format);
    } catch (reason) {
      error = invokeErrorMessage(reason);
    } finally { saving = false; }
  }
</script>

<Dialog id="convert-dialog" class="dlg convert-dialog" labelledby="convert-title" describedby="convert-about" busy={saving || (!info && !failed)} dismissible={!saving} {onClose}>
  <DialogHeader id="convert-title" title={info?.title ?? (failed ? 'This file could not be opened' : 'Opening the file…')} icon={failed ? 'warning' : 'reader'} tone={failed ? 'warning' : 'neutral'} closeDisabled={saving} {onClose} />
  <div class="dlg-body convert-body">
    <div id="convert-about" role="status">
      {#if failed}
        <p class="dlg-text">{failed}</p>
      {:else if info}
        <p class="dlg-note">{info.kind}. The original stays as it is.</p>
      {:else}
        <p class="dlg-text">Turning it into a page. This can take a moment.</p>
      {/if}
    </div>
    {#if info}
      {#if info.notes.length}
        <details class="convert-notes" open={!phone && info.notes.length < 4}>
          <summary>{info.notes.length === 1 ? 'One thing to know' : `${info.notes.length} things to know`}</summary>
          <ul>{#each info.notes as note (note)}<li>{note}</li>{/each}</ul>
        </details>
      {/if}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (a scrolling region has to be reachable by keyboard) -->
      <section class="convert-page" aria-label="Preview" tabindex="0">
        <LiveFragment
          initial={preview}
          context={{ documentId: info.documentId, profile, allowRemoteImages, render: (markdown) => render(markdown, info?.documentId ?? '') }}
          onRendered={() => undefined}
        />
        {#if preview.length < info.markdown.length}<p class="dlg-note convert-more">This is the beginning. The whole document opens when you save or read it.</p>{/if}
      </section>
    {/if}
    {#if error}<p class="dlg-text convert-error" role="alert">{error}</p>{/if}
  </div>
  <footer class="dlg-actions">
    {#if info}
      {#if phone}<p class="dlg-note convert-place">Saves to My documents.</p>{/if}
      <button class="secondary-button" type="button" disabled={saving} onclick={onRead}>Just read it</button>
      <button class="secondary-button" type="button" disabled={saving} title="A text file, with its pictures in a folder beside it" onclick={() => void save('md')}>Save as Markdown</button>
      <button bind:this={saveButton} class="primary-button" type="button" disabled={saving} title="One file that holds the text and its pictures" onclick={() => void save('slate')}>Save as Slate</button>
    {:else}
      <button class="secondary-button" type="button" data-autofocus onclick={onClose}>{failed ? 'Close' : 'Cancel'}</button>
    {/if}
  </footer>
</Dialog>
