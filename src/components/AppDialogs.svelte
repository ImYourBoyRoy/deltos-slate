<script lang="ts">
  import { useAppDialogs, type AppDialogActions } from '../lib/app-dialogs.svelte';
  import { useAppSettings } from '../lib/app-settings.svelte';
  import type { UpdaterController } from '../lib/app-updater.svelte';
  import { useDocumentStore } from '../lib/document-store.svelte';
  import { AUTHOR_SITE_URL, DONATE_VENMO_URL } from '../lib/project-links';
  import { aboutUpdateCopy, formatUpdateNotes, formatVersionLabel } from '../lib/updater';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    updater: UpdaterController;
    appVersion: string;
    actions: AppDialogActions;
  }

  let { updater, appVersion, actions }: Props = $props();

  const dialogs = useAppDialogs();
  const store = useDocumentStore();
  const settings = useAppSettings();

  const closingTab = $derived(store.get(dialogs.closeTabId));
  const reloadingTab = $derived(store.get(dialogs.reloadTabId));
  const conflictTab = $derived(store.get(dialogs.conflict?.tabId));
  /** "Discard all" asks once more on the button itself. */
  let confirmDiscardAll = $state(false);
</script>

{#if dialogs.closeTabId}
  <Dialog id="close-tab-dialog" role="alertdialog" class="dlg" labelledby="close-tab-title" describedby="close-tab-description" onClose={actions.cancelCloseTab}>
    <DialogHeader id="close-tab-title" title={`Close ${closingTab?.title ?? 'document'}?`} />
    <div class="dlg-body"><p id="close-tab-description" class="dlg-text">This document has unsaved edits. Close it and discard those edits?</p></div>
    <div class="dlg-actions"><button type="button" class="secondary-button danger-button" onclick={actions.confirmCloseTab}>Close without saving</button><button type="button" class="primary-button" data-autofocus onclick={actions.cancelCloseTab}>Keep editing</button></div>
  </Dialog>
{/if}

{#if dialogs.reloadTabId}
  <Dialog id="reload-dialog" role="alertdialog" class="dlg" labelledby="reload-title" describedby="reload-description" onClose={actions.cancelReload}>
    <DialogHeader id="reload-title" title={`Reload ${reloadingTab?.title ?? 'document'}?`} />
    <div class="dlg-body"><p id="reload-description" class="dlg-text">Reloading reads the file from disk and discards all unsaved edits in this tab.</p></div>
    <div class="dlg-actions"><button type="button" class="secondary-button danger-button" onclick={actions.confirmReload}>Reload from disk</button><button type="button" class="primary-button" data-autofocus onclick={actions.cancelReload}>Keep editing</button></div>
  </Dialog>
{/if}

{#if dialogs.assetDrop}
  <Dialog id="asset-drop-dialog" role="alertdialog" class="dlg" labelledby="asset-drop-title" describedby="asset-drop-description" onClose={actions.cancelAssetDrop}>
    <DialogHeader id="asset-drop-title" title="Use this image in place?" />
    <div class="dlg-body">
      <p id="asset-drop-description" class="dlg-text"><strong>{dialogs.assetDrop.info.name}</strong> ({Math.max(1, Math.round(dialogs.assetDrop.info.bytes / 1024))} KB) is already inside <code>{settings.assetFolder}</code>.</p>
      <p class="dlg-note">Linking keeps the existing file. Copying makes a separate asset with a collision-safe name.</p>
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" data-autofocus onclick={actions.cancelAssetDrop}>Cancel</button>
      <button type="button" class="secondary-button" onclick={() => actions.chooseAssetDrop('copy')}>Copy to asset folder</button>
      <button type="button" class="primary-button" onclick={() => actions.chooseAssetDrop('link')}>Link in place</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.defaultApp}
  <Dialog id="default-app-dialog" class="dlg" labelledby="default-app-title" describedby="default-app-description" onClose={actions.cancelDefaultApp}>
    <DialogHeader id="default-app-title" title="Make Deltos Slate the default?" />
    <div class="dlg-body">
      <p id="default-app-description" class="dlg-text">Use it to open <strong>.md</strong>, <strong>.markdown</strong>, <strong>.mdown</strong>, and <strong>.mkdown</strong> files.</p>
      <p class="dlg-note">Windows opens Default Apps so you can approve each type there; apps cannot change that silently. On macOS and Linux, confirming here applies the handlers for this account.</p>
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" onclick={actions.cancelDefaultApp}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus onclick={actions.confirmDefaultApp}>Continue</button>
    </div>
  </Dialog>
{/if}

{#if updater.showConfirm && updater.pending}
  <Dialog id="update-confirm-dialog" class="dlg dlg-wide" labelledby="update-confirm-title" describedby="update-confirm-description" onClose={() => updater.closeConfirm()}>
    <DialogHeader id="update-confirm-title" title={`Install ${formatVersionLabel(updater.pending.version)}?`} />
    <div class="dlg-body">
      <p id="update-confirm-description" class="dlg-text">Download and install the signed update? Deltos Slate will restart when installation finishes.</p>
      {#if updater.pending.body?.trim()}
        <div class="update-notes"><strong>Release notes</strong><p>{formatUpdateNotes(updater.pending.body)}</p></div>
      {/if}
      {#if updater.errorMessage}
        <p class="update-error" role="alert">{updater.errorMessage}</p>
      {/if}
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" onclick={() => updater.closeConfirm()}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus disabled={updater.installing} onclick={() => void updater.confirmInstall()}>{updater.installing ? 'Preparing…' : updater.errorMessage ? 'Try again' : 'Download and install'}</button>
    </div>
  </Dialog>
{/if}

{#if updater.showDirtyWarn && updater.pending}
  {@const dirtyCount = updater.dirtyCount}
  <Dialog id="update-dirty-dialog" class="dlg dlg-wide" labelledby="update-dirty-title" describedby="update-dirty-description" dismissible={!updater.installing} onClose={() => updater.closeDirtyWarning()}>
    <DialogHeader id="update-dirty-title" title="Save your edits before updating?" />
    <div class="dlg-body">
      <p id="update-dirty-description" class="dlg-text">You have unsaved edits in {dirtyCount} document{dirtyCount === 1 ? '' : 's'}. Deltos Slate will save recovery snapshots before installing {formatVersionLabel(updater.pending.version)}. You can restore them after the restart.</p>
      {#if updater.pending.body?.trim()}
        <div class="update-notes"><strong>Release notes</strong><p>{formatUpdateNotes(updater.pending.body)}</p></div>
      {/if}
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" disabled={updater.installing} onclick={() => updater.closeDirtyWarning()}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus disabled={updater.installing} onclick={() => void updater.confirmInstall()}>{updater.installing ? 'Saving…' : 'Save snapshot and install'}</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.about}
  <Dialog id="about-dialog" class="dlg dlg-about" labelledby="about-title" onClose={actions.closeAbout}>
    <button class="about-close icon-button" type="button" aria-label="Close About" title="Close" data-autofocus onclick={actions.closeAbout}><Icon name="close" size={16} /></button>
    <img class="about-logo" src="/deltos-slate.png" alt="" aria-hidden="true" />
    <h2 id="about-title" class="about-title">Deltos Slate</h2>
    <p class="about-version">Version {appVersion}</p>
    <p class="about-copy">Read, edit, and save Markdown files.</p>
    <div class="about-update-row">
      {#if updater.checkState === 'available' && updater.pending}
        <button class="primary-button" type="button" onclick={() => updater.promptInstall()}>Install {formatVersionLabel(updater.pending.version)}…</button>
      {:else if updater.installing}
        <button class="secondary-button" type="button" disabled>Installing {updater.progress}%</button>
      {:else}
        <button class="secondary-button" type="button" disabled={updater.checkState === 'checking'} onclick={actions.checkForUpdates}>
          {updater.checkState === 'checking' ? 'Checking…' : 'Check for updates'}
        </button>
      {/if}
      <p class="about-update" aria-live="polite">{updater.checkState === 'idle' ? '' : aboutUpdateCopy(updater.checkState, updater.pending?.version)}</p>
    </div>
    <nav class="about-links" aria-label="Project links">
      <button class="text-link about-github" type="button" onclick={actions.openGithub}>GitHub repository <Icon name="external" size={12} /></button>
      <button class="text-link" type="button" onclick={() => actions.openProjectLink(AUTHOR_SITE_URL, 'the author website')}>Roy Dawson IV <Icon name="external" size={12} /></button>
      <button class="text-link about-donate" type="button" onclick={() => actions.openProjectLink(DONATE_VENMO_URL, 'Venmo')}>Support development <Icon name="external" size={12} /></button>
    </nav>
  </Dialog>
{/if}

{#if dialogs.recoveryItems.length}
  <Dialog id="recovery-dialog" role="alertdialog" class="dlg dlg-wide recovery-modal" labelledby="recovery-title" describedby="recovery-description" dismissible={false}>
    <DialogHeader id="recovery-title" title="Recover unsaved edits" icon="recent" />
    <div class="dlg-body">
      <p id="recovery-description" class="dlg-text">Deltos Slate kept snapshots of edits that were not saved. Restore brings the selected one back; Discard deletes its snapshot.</p>
      <div class="recovery-list">
        {#each dialogs.recoveryItems as item (item.documentId)}
          <button type="button" class:active={dialogs.selectedRecoveryId === item.documentId} aria-pressed={dialogs.selectedRecoveryId === item.documentId} onclick={() => { dialogs.selectedRecoveryId = item.documentId; confirmDiscardAll = false; }}>
            <strong>{item.originalPath.split(/[\\/]/).at(-1)}</strong>
            <small>{item.preview}</small>
          </button>
        {/each}
      </div>
    </div>
    <div class="dlg-actions">
      {#if dialogs.recoveryItems.length > 1}
        <button class="secondary-button" class:danger-button={confirmDiscardAll} type="button" onclick={() => { if (confirmDiscardAll) actions.discardAllRecovery(); confirmDiscardAll = !confirmDiscardAll; }}>{confirmDiscardAll ? `Delete all ${dialogs.recoveryItems.length}?` : 'Discard all…'}</button>
      {/if}
      <button class="secondary-button" type="button" onclick={actions.discardRecovery}>Discard</button>
      <button class="primary-button" type="button" data-autofocus onclick={actions.restoreRecovery}>Restore</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.conflict}
  <Dialog id="conflict-dialog" role="alertdialog" class="dlg dlg-compare" labelledby="conflict-title" describedby="conflict-description" dismissible={false}>
    <DialogHeader id="conflict-title" title="Changed in two places" icon="warning" tone="warning" />
    <div class="dlg-body">
      <!-- Opens while someone is typing: focus rests on the text, so Enter or Space chooses nothing. -->
      <p id="conflict-description" class="dlg-text" tabindex="-1" data-autofocus>Another app or device changed this document while you were writing. Choose which one to go on with; the other is kept under Earlier versions.</p>
      <div class="compare-grid"><div><span>Your version</span><pre>{conflictTab?.source}</pre></div><div><span>The other version</span><pre>{dialogs.conflict.diskSource}</pre></div></div>
    </div>
    <div class="dlg-actions"><button class="secondary-button" type="button" onclick={actions.reloadFromConflict}>Use the other</button><button class="primary-button" type="button" onclick={actions.keepMine}>Use mine</button></div>
  </Dialog>
{/if}

{#if dialogs.recoveryError && !dialogs.shutdownConfirm}
  <Dialog id="recovery-error-dialog" role="alertdialog" class="dlg" labelledby="recovery-error-title" describedby="recovery-error-description" dismissible={false}>
    <DialogHeader id="recovery-error-title" title="Recovery needs attention" icon="warning" tone="danger" />
    <div class="dlg-body"><p id="recovery-error-description" class="dlg-text">{dialogs.recoveryError}</p></div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" data-autofocus onclick={actions.dismissRecoveryError}>Keep editing</button>
      <button type="button" class="primary-button" onclick={actions.retryRecovery}>Retry snapshot</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.shutdownConfirm}
  <Dialog id="shutdown-dialog" role="alertdialog" class="dlg dlg-wide" labelledby="shutdown-title" describedby="shutdown-description" busy={dialogs.shutdownBusy} dismissible={!dialogs.shutdownBusy} onClose={actions.cancelShutdown}>
    <DialogHeader id="shutdown-title" title="Protect unsaved edits before quitting" />
    <div class="dlg-body">
      <p id="shutdown-description" class="dlg-text">Save your documents now, or keep recovery snapshots to restore next time.</p>
      {#if dialogs.shutdownError}<p class="update-error" role="alert">{dialogs.shutdownError}</p>{/if}
    </div>
    <div class="dlg-actions">
      <button id="shutdown-cancel" class="secondary-button" type="button" data-autofocus disabled={dialogs.shutdownBusy} onclick={actions.cancelShutdown}>Cancel</button>
      <button class="secondary-button" type="button" disabled={dialogs.shutdownBusy} onclick={() => actions.finishShutdown('recover')}>Keep recovery and quit</button>
      <button class="primary-button" type="button" disabled={dialogs.shutdownBusy} onclick={() => actions.finishShutdown('save')}>Save all and quit</button>
    </div>
  </Dialog>
{/if}
