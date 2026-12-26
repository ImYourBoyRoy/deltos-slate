<script lang="ts">
  // ./src/components/FileDialogs.svelte
  // New document, rename, move, move to trash, export, and cloud folders.
  // Loaded the first time one of them opens.
  import { folderPaths, isDeletedEntry, parentFolder, type ExportFormat, type FileActions, type FileDialog, type ShareFormat } from '../lib/file-actions.svelte';
  import { useAppSettings } from '../lib/app-settings.svelte';
  import { documentTemplates } from '../lib/templates';
  import type { FileNode, WorkspaceInfo } from '../lib/types';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    dialog: FileDialog;
    actions: FileActions;
    workspace: WorkspaceInfo | null;
    onOpenFrom: (kind: 'file' | 'folder', location: string) => void;
  }

  let { dialog, actions, workspace, onOpenFrom }: Props = $props();

  const templates = documentTemplates();
  const folders = $derived(workspace ? folderPaths(workspace.root) : []);
  // Each opening starts from the dialog's own values; typing then changes them.
  let templateId = $state('blank');
  let typedName = $state<string | null>(null);
  let typedFolder = $state<string | null>(null);
  let chosenFormat = $state<ExportFormat | null>(null);
  let shareFormat = $state<ShareFormat>('slate');
  let includeRemote = $state(true);
  const settings = useAppSettings();
  let chosenType = $state<'slate' | 'md' | null>(null);
  const fileType = $derived(chosenType ?? settings.newDocumentType);

  const template = $derived(templates.find((item) => item.id === templateId) ?? templates[0]!);
  const stem = (node: FileNode) => (node.isDirectory ? node.name : node.name.replace(/\.[^.]+$/u, ''));
  const name = $derived(typedName ?? (dialog.kind === 'rename' ? stem(dialog.node) : dialog.kind === 'new' ? template.fileName : ''));
  const folder = $derived(typedFolder ?? (dialog.kind === 'new' ? dialog.folder : dialog.kind === 'move' ? parentFolder(dialog.node.relativePath) : ''));
  const format = $derived(chosenFormat ?? (dialog.kind === 'export' ? dialog.format : 'slate'));
  const cleanFolder = $derived(folder.trim().replaceAll('\\', '/').replace(/^\/+|\/+$/gu, ''));
  const newFolder = $derived(cleanFolder !== '' && !folders.includes(cleanFolder));

  const FORMATS: { id: ExportFormat; title: string; detail: string }[] = [
    { id: 'slate', title: 'Slate (.slate)', detail: 'One file with the Markdown and its images. Opens and edits in this app, on a computer or phone.' },
    { id: 'textpack', title: 'TextPack (.textpack)', detail: 'The same, for other apps that support TextBundle, such as Bear and Ulysses.' },
    { id: 'html', title: 'Web page (.html)', detail: 'One file that opens in any browser, with images, diagrams and math included.' },
  ];

  const SHARE_FORMATS: { id: ShareFormat; title: string; detail: string }[] = [
    { id: 'slate', title: 'Slate (.slate)', detail: 'The document and its images in one file, to edit in this app.' },
    { id: 'html', title: 'Web page (.html)', detail: 'One file that opens in any browser, for people without the app.' },
    { id: 'md', title: 'Markdown text (.md)', detail: 'Just the text, for any editor. Images are not included.' },
  ];

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (dialog.kind === 'new') void actions.create(/\.(?:slate|textpack|md|markdown|mdown|mkdown)$/iu.test(name.trim()) ? name : `${name.trim()}.${fileType}`, cleanFolder, template.source);
    else if (dialog.kind === 'rename') void actions.rename(dialog.node, name);
    else if (dialog.kind === 'move') void actions.move(dialog.node, cleanFolder);
    else if (dialog.kind === 'share') void actions.share(shareFormat, includeRemote);
    else if (dialog.kind === 'export') void actions.export(format, includeRemote);
  }

  function selectAll(input: HTMLInputElement) {
    queueMicrotask(() => input.select());
  }
</script>

{#snippet folderField()}
  <label>Folder<input list="workspace-folders" value={folder} placeholder={workspace?.name ?? ''} autocomplete="off" spellcheck="false" oninput={(event) => { typedFolder = event.currentTarget.value; }} /></label>
  <datalist id="workspace-folders">{#each folders as path (path)}<option value={path}></option>{/each}</datalist>
  <p class="dlg-note">{newFolder ? 'This folder will be created.' : cleanFolder ? '' : `Saved at the top of ${workspace?.name ?? 'the workspace'}.`}</p>
{/snippet}

{#snippet problem()}
  {#if actions.error}<p class="dialog-error" role="alert">{actions.error}</p>{/if}
{/snippet}

{#snippet buttons(label: string, disabled = false)}
  <div class="dlg-actions">
    <button type="button" class="secondary-button" disabled={actions.busy} onclick={() => actions.close()}>Cancel</button>
    <button type="submit" class="primary-button" disabled={disabled || actions.busy}>{label}</button>
  </div>
{/snippet}

{#if dialog.kind === 'new'}
  <Dialog id="new-document-dialog" class="dlg dlg-wide" labelledby="new-document-title" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="new-document-title" title="New document" onClose={() => actions.close()} />
    <form class="dlg-form" onsubmit={submit}>
      <div class="dlg-body dlg-fields">
        <fieldset class="template-grid">
          <legend>Start from</legend>
          {#each templates as item (item.id)}
            <label class="template-card"><input type="radio" name="template" value={item.id} checked={item.id === templateId} data-autofocus={item.id === templateId ? '' : undefined} onchange={() => { templateId = item.id; }} /><strong>{item.title}</strong><small>{item.detail}</small></label>
          {/each}
        </fieldset>
        {#if workspace}
          <label>Name<input value={name} required autocomplete="off" spellcheck="false" oninput={(event) => { typedName = event.currentTarget.value; }} /></label>
          <label>Type<select value={fileType} onchange={(event) => { chosenType = event.currentTarget.value as 'slate' | 'md'; }}><option value="slate">Slate (.slate)</option><option value="md">Markdown (.md)</option></select></label>
          <p class="dlg-note">{fileType === 'slate' ? 'One file that also holds the images you add.' : 'Plain text for Git, GitHub and other editors. Images are kept beside it.'}</p>
          {@render folderField()}
        {/if}
        {@render problem()}
      </div>
      {@render buttons('Create', Boolean(workspace) && !name.trim())}
    </form>
  </Dialog>
{:else if dialog.kind === 'rename'}
  <Dialog id="rename-dialog" class="dlg" labelledby="rename-title" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="rename-title" title={`Rename ${dialog.node.name}`} />
    <form class="dlg-form" onsubmit={submit}>
      <div class="dlg-body dlg-fields">
        <label>New name<input value={name} required data-autofocus autocomplete="off" spellcheck="false" use:selectAll oninput={(event) => { typedName = event.currentTarget.value; }} /></label>
        <p class="dlg-note">Links to {dialog.node.isDirectory ? 'documents in this folder' : 'this document'} are updated in this workspace.</p>
        {@render problem()}
      </div>
      {@render buttons('Rename', !name.trim() || name === stem(dialog.node))}
    </form>
  </Dialog>
{:else if dialog.kind === 'move'}
  <Dialog id="move-dialog" class="dlg" labelledby="move-title" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="move-title" title={`Move ${dialog.node.name}`} />
    <form class="dlg-form" onsubmit={submit}>
      <div class="dlg-body dlg-fields">
        {@render folderField()}
        <p class="dlg-note">Links are updated in this workspace.</p>
        {@render problem()}
      </div>
      {@render buttons('Move', cleanFolder === parentFolder(dialog.node.relativePath))}
    </form>
  </Dialog>
{:else if dialog.kind === 'trash'}
  {@const node = dialog.node}
  {@const forever = Boolean(workspace?.library) && isDeletedEntry(node.relativePath)}
  <Dialog id="trash-dialog" role="alertdialog" class="dlg" labelledby="trash-title" describedby="trash-description" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="trash-title" title={forever ? `Delete ${node.name} forever?` : workspace?.library ? `Delete ${node.name}?` : `Move ${node.name} to the trash?`} />
    <div class="dlg-body dlg-fields">
      <p id="trash-description" class="dlg-text">{node.isDirectory ? 'Everything in this folder goes with it, including files that are not shown here. ' : ''}{forever ? 'This cannot be undone.' : workspace?.library ? 'It moves to the “Recently deleted” folder, where you can move it back.' : 'You can restore it from your computer’s trash.'}</p>
      {@render problem()}
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" data-autofocus disabled={actions.busy} onclick={() => actions.close()}>Cancel</button>
      <button type="button" class="secondary-button danger-button" disabled={actions.busy} onclick={() => void actions.trash(node)}>{workspace?.library ? 'Delete' : 'Move to trash'}</button>
    </div>
  </Dialog>
{:else if dialog.kind === 'export' && dialog.result}
  {@const result = dialog.result}
  <Dialog id="export-result-dialog" class="dlg" labelledby="export-result-title" onClose={() => actions.close()}>
    <DialogHeader id="export-result-title" title="Exported, but some images were left out" icon="warning" tone="warning" />
    <div class="dlg-body">
      <p class="dlg-text">The file was saved. These images are not inside it:</p>
      <ul class="export-skipped">{#each result.skipped as item, index (index)}<li>{item}</li>{/each}</ul>
    </div>
    <div class="dlg-actions"><button type="button" class="primary-button" data-autofocus onclick={() => actions.close()}>Close</button></div>
  </Dialog>
{:else if dialog.kind === 'export'}
  <Dialog id="export-dialog" class="dlg" labelledby="export-title" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="export-title" title="Export for offline use" />
    <form class="dlg-form" onsubmit={submit}>
      <div class="dlg-body dlg-fields">
        <fieldset class="template-grid export-formats">
          <legend>Format</legend>
          {#each FORMATS as item (item.id)}
            <label class="template-card"><input type="radio" name="export-format" value={item.id} checked={item.id === format} data-autofocus={item.id === format ? '' : undefined} onchange={() => { chosenFormat = item.id; }} /><strong>{item.title}</strong><small>{item.detail}</small></label>
          {/each}
        </fieldset>
        <label class="checkbox"><input type="checkbox" bind:checked={includeRemote} />Download and include online images</label>
        {@render problem()}
      </div>
      {@render buttons(actions.busy ? 'Exporting…' : 'Export')}
    </form>
  </Dialog>
{:else if dialog.kind === 'share'}
  <Dialog id="share-dialog" class="dlg" labelledby="share-title" busy={actions.busy} onClose={() => actions.close()}>
    <DialogHeader id="share-title" title="Share document" />
    <form class="dlg-form" onsubmit={submit}>
      <div class="dlg-body dlg-fields">
        <fieldset class="template-grid export-formats">
          <legend>Send as</legend>
          {#each SHARE_FORMATS as item (item.id)}
            <label class="template-card"><input type="radio" name="share-format" value={item.id} checked={item.id === shareFormat} data-autofocus={item.id === shareFormat ? '' : undefined} onchange={() => { shareFormat = item.id; }} /><strong>{item.title}</strong><small>{item.detail}</small></label>
          {/each}
        </fieldset>
        {#if shareFormat !== 'md'}<label class="checkbox"><input type="checkbox" bind:checked={includeRemote} />Download and include online images</label>{/if}
        {@render problem()}
      </div>
      {@render buttons(actions.busy ? 'Preparing…' : 'Share')}
    </form>
  </Dialog>
{:else if dialog.kind === 'cloud'}
  <Dialog id="cloud-dialog" class="dlg" labelledby="cloud-title" onClose={() => actions.close()}>
    <DialogHeader id="cloud-title" title="Open from cloud storage" onClose={() => actions.close()} />
    <div class="dlg-body">
      {#if dialog.locations.length}
        <ul class="cloud-list">
          {#each dialog.locations as location, index (location.id)}
            <li>
              <Icon name="folder" size={18} /><strong>{location.label}</strong>
              <button type="button" class="secondary-button" data-autofocus={index === 0 ? '' : undefined} aria-label={`Open a file from ${location.label}`} onclick={() => onOpenFrom('file', location.id)}>File</button>
              <button type="button" class="secondary-button" aria-label={`Open a folder from ${location.label}`} onclick={() => onOpenFrom('folder', location.id)}>Folder</button>
            </li>
          {/each}
        </ul>
        <p class="dlg-note">Files open from the synced folder on this computer. Changes you save sync the usual way.</p>
      {:else}
        <p class="dlg-text">No synced folder was found on this computer. Install the desktop app of Google Drive, iCloud, OneDrive, Dropbox or Box, sign in there, and your files appear here.</p>
      {/if}
    </div>
    <div class="dlg-actions"><button type="button" class="secondary-button" onclick={() => actions.close()}>Close</button></div>
  </Dialog>
{/if}
