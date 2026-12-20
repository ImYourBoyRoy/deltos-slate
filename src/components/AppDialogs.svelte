<script lang="ts">
  import { useAppDialogs, type AppDialogActions } from '../lib/app-dialogs.svelte';
  import { useAppSettings } from '../lib/app-settings.svelte';
  import type { UpdaterController } from '../lib/app-updater.svelte';
  import { useDocumentStore } from '../lib/document-store.svelte';
  import { AUTHOR_SITE_URL, DONATE_VENMO_URL } from '../lib/project-links';
  import { aboutUpdateCopy, formatUpdateNotes, formatVersionLabel } from '../lib/updater';
  import Dialog from './Dialog.svelte';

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
</script>

{#if dialogs.closeTabId}
  <Dialog id="close-tab-dialog" role="alertdialog" class="settings-modal default-app-confirm" labelledby="close-tab-title" describedby="close-tab-description" onClose={actions.cancelCloseTab}>
    <div class="settings-header"><div><span class="eyebrow">Unsaved changes</span><h2 id="close-tab-title">Close {closingTab?.title ?? 'document'}?</h2></div><button class="icon-button" type="button" aria-label="Cancel" onclick={actions.cancelCloseTab}>×</button></div>
    <p id="close-tab-description">This document has unsaved edits. Close it and discard those edits?</p>
    <div class="default-app-actions"><button type="button" class="secondary-button" onclick={actions.cancelCloseTab}>Keep editing</button><button type="button" class="primary-button" data-autofocus onclick={actions.confirmCloseTab}>Close without saving</button></div>
  </Dialog>
{/if}

{#if dialogs.reloadTabId}
  <Dialog id="reload-dialog" role="alertdialog" class="settings-modal default-app-confirm" labelledby="reload-title" describedby="reload-description" onClose={actions.cancelReload}>
    <div class="settings-header"><div><span class="eyebrow">Unsaved changes</span><h2 id="reload-title">Reload {reloadingTab?.title ?? 'document'}?</h2></div><button class="icon-button" type="button" aria-label="Cancel" onclick={actions.cancelReload}>×</button></div>
    <p id="reload-description">Reloading reads the file from disk and discards all unsaved edits in this tab.</p>
    <div class="default-app-actions"><button type="button" class="secondary-button" onclick={actions.cancelReload}>Keep editing</button><button type="button" class="primary-button" data-autofocus onclick={actions.confirmReload}>Reload from disk</button></div>
  </Dialog>
{/if}

{#if dialogs.assetDrop}
  <Dialog id="asset-drop-dialog" role="alertdialog" class="settings-modal default-app-confirm" labelledby="asset-drop-title" describedby="asset-drop-description" onClose={actions.cancelAssetDrop}>
    <div class="settings-header"><div><span class="eyebrow">Dropped image</span><h2 id="asset-drop-title">Use image in place?</h2></div><button class="icon-button" type="button" aria-label="Cancel image drop" onclick={actions.cancelAssetDrop}>×</button></div>
    <p id="asset-drop-description"><strong>{dialogs.assetDrop.info.name}</strong> ({Math.max(1, Math.round(dialogs.assetDrop.info.bytes / 1024))} KB) is already inside <code>{settings.assetFolder}</code>.</p>
    <p class="default-app-note">Link in place keeps the existing file. Copy creates a separate asset with collision-safe naming.</p>
    <div class="default-app-actions">
      <button type="button" class="secondary-button" data-autofocus onclick={actions.cancelAssetDrop}>Cancel</button>
      <button type="button" class="secondary-button" onclick={() => actions.chooseAssetDrop('copy')}>Copy to asset folder</button>
      <button type="button" class="primary-button" onclick={() => actions.chooseAssetDrop('link')}>Link in place</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.defaultApp}
  <Dialog id="default-app-dialog" class="settings-modal default-app-confirm" label="Make Markdown Desktop the default" onClose={actions.cancelDefaultApp}>
    <div class="settings-header"><div><span class="eyebrow">Integration</span><h2>Make default?</h2></div><button class="icon-button" type="button" aria-label="Cancel" onclick={actions.cancelDefaultApp}>×</button></div>
    <p>Make Markdown Desktop the default app for <strong>.md</strong>, <strong>.markdown</strong>, <strong>.mdown</strong>, and <strong>.mkdown</strong>?</p>
    <p class="default-app-note">Windows will open Default Apps so you can approve each type there — apps cannot change that silently. On macOS and Linux, confirming here applies the handlers for this account.</p>
    <div class="default-app-actions">
      <button type="button" class="secondary-button" onclick={actions.cancelDefaultApp}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus onclick={actions.confirmDefaultApp}>Yes, continue</button>
    </div>
  </Dialog>
{/if}

{#if updater.showConfirm && updater.pending}
  <Dialog id="update-confirm-dialog" class="settings-modal default-app-confirm" labelledby="update-confirm-title" describedby="update-confirm-description" onClose={() => updater.closeConfirm()}>
    <div class="settings-header"><div><span class="eyebrow">Updates</span><h2 id="update-confirm-title">Install {formatVersionLabel(updater.pending.version)}?</h2></div><button class="icon-button" type="button" aria-label="Cancel" onclick={() => updater.closeConfirm()}>×</button></div>
    <p id="update-confirm-description">Download and install the signed update? Markdown Desktop will restart when installation finishes.</p>
    {#if updater.pending.body?.trim()}
      <div class="update-notes"><strong>Release notes</strong><p>{formatUpdateNotes(updater.pending.body)}</p></div>
    {/if}
    {#if updater.errorMessage}
      <p class="update-error" role="alert">{updater.errorMessage}</p>
    {/if}
    <div class="default-app-actions">
      <button type="button" class="secondary-button" onclick={() => updater.closeConfirm()}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus disabled={updater.installing} onclick={() => void updater.confirmInstall()}>{updater.installing ? 'Preparing…' : updater.errorMessage ? 'Try again' : 'Download and install'}</button>
    </div>
  </Dialog>
{/if}

{#if updater.showDirtyWarn && updater.pending}
  {@const dirtyCount = updater.dirtyCount}
  <Dialog id="update-dirty-dialog" class="settings-modal default-app-confirm" labelledby="update-dirty-title" describedby="update-dirty-description" dismissible={!updater.installing} onClose={() => updater.closeDirtyWarning()}>
    <div class="settings-header"><div><span class="eyebrow">Updates</span><h2 id="update-dirty-title">Unsaved changes</h2></div><button class="icon-button" type="button" aria-label="Cancel" disabled={updater.installing} onclick={() => updater.closeDirtyWarning()}>×</button></div>
    <p id="update-dirty-description">You have unsaved edits in {dirtyCount} document{dirtyCount === 1 ? '' : 's'}. Markdown Desktop will save recovery snapshots before installing {formatVersionLabel(updater.pending.version)}. You can restore them after the restart.</p>
    {#if updater.pending.body?.trim()}
      <div class="update-notes"><strong>Release notes</strong><p>{formatUpdateNotes(updater.pending.body)}</p></div>
    {/if}
    <div class="default-app-actions">
      <button type="button" class="secondary-button" disabled={updater.installing} onclick={() => updater.closeDirtyWarning()}>Cancel</button>
      <button type="button" class="primary-button" data-autofocus disabled={updater.installing} onclick={() => void updater.confirmInstall()}>{updater.installing ? 'Saving…' : 'Save snapshot and install'}</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.about}
  <Dialog id="about-dialog" class="about-modal" label="About Markdown Desktop" onClose={actions.closeAbout}>
    <button class="about-close icon-button" type="button" aria-label="Close About" data-autofocus onclick={actions.closeAbout}>×</button>
    <img class="about-logo" src="/markdown-desktop.png" alt="" aria-hidden="true" />
    <p class="eyebrow">Markdown Desktop</p>
    <h2>Markdown Desktop</h2>
    <p class="about-copy">Open, read, edit, and save ordinary Markdown files on your computer.</p>
    <p class="about-version">Version {appVersion}</p>
    <div class="about-actions">
      <button class="secondary-button about-github" type="button" onclick={actions.openGithub}>GitHub repository ↗</button>
      <button class="secondary-button" type="button" onclick={() => actions.openProjectLink(AUTHOR_SITE_URL, 'the author website')}>Roy Dawson IV ↗</button>
      <button class="secondary-button about-donate" type="button" onclick={() => actions.openProjectLink(DONATE_VENMO_URL, 'Venmo')}>Support development ↗</button>
      {#if updater.checkState === 'available' && updater.pending}
        <button class="primary-button" type="button" onclick={() => updater.promptInstall()}>Install {formatVersionLabel(updater.pending.version)}…</button>
      {:else if updater.installing}
        <button class="secondary-button" type="button" disabled>Installing {updater.progress}%</button>
      {:else}
        <button class="secondary-button" type="button" disabled={updater.checkState === 'checking'} onclick={actions.checkForUpdates}>
          {updater.checkState === 'checking' ? 'Checking…' : 'Check for updates'}
        </button>
      {/if}
    </div>
    <p class="about-update" aria-live="polite">{aboutUpdateCopy(updater.checkState, updater.pending?.version)}</p>
  </Dialog>
{/if}

{#if dialogs.recoveryItems.length}
  <Dialog id="recovery-dialog" role="alertdialog" class="conflict-modal recovery-modal" label="Recover unsaved edits" dismissible={false}>
    <div class="conflict-icon recovery-icon" aria-hidden="true"></div>
    <h2>Unsaved edits were recovered</h2>
    <p>Markdown Desktop found crash snapshots. Restore keeps your in-memory edits; discard deletes the snapshot.</p>
    <div class="recovery-list">
      {#each dialogs.recoveryItems as item (item.documentId)}
        <button type="button" class:active={dialogs.selectedRecoveryId === item.documentId} onclick={() => (dialogs.selectedRecoveryId = item.documentId)}>
          <strong>{item.originalPath.split(/[\\/]/).at(-1)}</strong>
          <small>{item.preview}</small>
        </button>
      {/each}
    </div>
    <div class="modal-actions">
      <button class="secondary-button" type="button" onclick={actions.discardRecovery}>Discard</button>
      <button class="primary-button" type="button" data-autofocus onclick={actions.restoreRecovery}>Restore</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.conflict}
  <Dialog id="conflict-dialog" role="alertdialog" class="conflict-modal" label="File changed on disk" dismissible={false}>
    <div class="conflict-icon" aria-hidden="true"></div><h2>File changed on disk</h2><p>This document changed in another application while you had unsaved edits. Nothing was overwritten.</p>
    <div class="compare-grid"><div><span>Your edits</span><pre>{conflictTab?.source}</pre></div><div><span>Disk version</span><pre>{dialogs.conflict.diskSource}</pre></div></div>
    <div class="modal-actions"><button class="secondary-button" type="button" onclick={actions.keepMine}>Keep Mine</button><button class="primary-button" type="button" data-autofocus onclick={actions.reloadFromConflict}>Reload Disk Version</button></div>
  </Dialog>
{/if}

{#if dialogs.recoveryError && !dialogs.shutdownConfirm}
  <Dialog id="recovery-error-dialog" role="alertdialog" class="conflict-modal" label="Recovery needs attention" dismissible={false}>
    <h2>Recovery needs attention</h2><p>{dialogs.recoveryError}</p>
    <div class="modal-actions">
      <button type="button" class="secondary-button" data-autofocus onclick={actions.dismissRecoveryError}>Keep editing</button>
      <button type="button" class="primary-button" onclick={actions.retryRecovery}>Retry snapshot</button>
    </div>
  </Dialog>
{/if}

{#if dialogs.shutdownConfirm}
  <Dialog id="shutdown-dialog" role="alertdialog" class="conflict-modal" labelledby="shutdown-title" describedby="shutdown-description" busy={dialogs.shutdownBusy} dismissible={!dialogs.shutdownBusy} onClose={actions.cancelShutdown}>
    <h2 id="shutdown-title">Protect unsaved edits before quitting</h2>
    <p id="shutdown-description">Save your documents now, or keep recovery snapshots to restore next time.</p>
    {#if dialogs.shutdownError}<p role="alert">{dialogs.shutdownError}</p>{/if}
    <div class="modal-actions">
      <button id="shutdown-cancel" class="secondary-button" type="button" data-autofocus disabled={dialogs.shutdownBusy} onclick={actions.cancelShutdown}>Cancel</button>
      <button class="secondary-button" type="button" disabled={dialogs.shutdownBusy} onclick={() => actions.finishShutdown('recover')}>Keep recovery and quit</button>
      <button class="primary-button" type="button" disabled={dialogs.shutdownBusy} onclick={() => actions.finishShutdown('save')}>Save all and quit</button>
    </div>
  </Dialog>
{/if}
