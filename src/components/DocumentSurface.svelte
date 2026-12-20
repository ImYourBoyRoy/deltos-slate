<script lang="ts">
  import type { Tab } from '../lib/app-shell';
  import type { DocumentSurfaceActions, DocumentSurfaceModel } from '../lib/document-surface';
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentDirectory, recentDocumentName, recentDocumentSummary } from '../lib/recent-documents';
  import Icon from './Icon.svelte';
  import MarkdownEditor from './MarkdownEditor.svelte';
  import MarkdownView from './MarkdownView.svelte';
  import DocumentLoading from './DocumentLoading.svelte';
  import { documentTabDomId } from './DocumentTabs.svelte';

  interface Props {
    active: Tab | null;
    /** Reactive state, implemented with getters so each field tracks on its own. */
    model: DocumentSurfaceModel;
    actions: DocumentSurfaceActions;
  }

  let { active, model, actions }: Props = $props();

  const find = $derived(model.find);
  // Kept as a named binding: the accessibility source audit looks for this
  // exact inert/aria-hidden pairing on the source pane.
  const sourceViewVisible = $derived(model.sourceViewVisible);
  const compatibility = $derived(model.compatibilitySummary);
  // Phones (compact portrait and short landscape) get a different, quieter
  // document chrome; the desktop markup below is left exactly as it was.
  const phone = $derived(layout.sidebarsAreDrawers);
  // Phone find bar: the replace field sits behind a toggle.
  let replaceOpen = $state(false);
  // Only a problem earns space in the phone chrome.
  const compatibilityProblem = $derived(
    model.compatibilityTarget !== 'none' && (compatibility.errors > 0 || compatibility.warnings > 0),
  );
  const findStatus = $derived(
    find.query ? (find.matches.length ? `${find.activeIndex + 1} of ${find.matches.length}` : 'No matches') : '',
  );
</script>

<main class="document-area" aria-label="Document" aria-busy={model.loading !== null}>
  {#if (model.showWelcome || !active) && phone}
    <section class="welcome welcome-phone">
      <div class="welcome-phone-hero">
        <img class="welcome-logo" src="/markdown-desktop.png" alt="" aria-hidden="true" />
        <h1>Markdown</h1>
        <button class="primary-button" type="button" onclick={actions.openFile}>Open file</button>
      </div>
      {#if model.recentDocuments.length}
        <section class="welcome-recent" aria-label="Recent documents">
          <h2>Recent documents</h2>
          <ul class="welcome-recent-list">
            {#each model.recentDocuments as path (path)}
              {@const summary = recentDocumentSummary(path)}
              <li>
                <button type="button" onclick={() => actions.openRecent(path)}>
                  <Icon name="file" size={24} strokeWidth={1.5} />
                  <span class="welcome-recent-text">
                    <strong>{summary.name}</strong>
                    {#if summary.detail}<small>{summary.detail}</small>{/if}
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {:else}
        <div class="welcome-empty">
          <Icon name="documents" size={32} strokeWidth={1.25} />
          <p>Files you open show up here.</p>
        </div>
      {/if}
    </section>
  {:else if model.showWelcome || !active}
    <section class="welcome">
      <img class="welcome-logo" src="/markdown-desktop.png" alt="" aria-hidden="true" />
      <p class="eyebrow">Markdown Desktop</p>
      <h1>Open a Markdown file.<br /><em>Read or edit it.</em></h1>
      <p class="welcome-copy">Edit safe Markdown blocks directly in the rendered view, or open the source drawer whenever you need exact syntax.</p>
      <div class="welcome-actions"><button class="primary-button" type="button" onclick={actions.openFile}>Open Markdown</button><button class="secondary-button" type="button" onclick={actions.openFolder}>Open Workspace</button></div>
      {#if model.recentDocuments.length}
        <section class="welcome-recent" aria-label="Recent documents">
          <h2>Recent documents</h2>
          <ul class="welcome-recent-list">
            {#each model.recentDocuments as path (path)}
              <li>
                <button type="button" title={path} onclick={() => actions.openRecent(path)}>
                  <strong>{recentDocumentName(path)}</strong>
                  <small>{recentDocumentDirectory(path)}</small>
                </button>
              </li>
            {/each}
          </ul>
        </section>
      {/if}
      <div class="welcome-hints"><span><kbd>{model.shortcuts.open}</kbd> Open</span><span><kbd>{model.shortcuts.quickOpen}</kbd> Quick open</span><span><kbd>{model.shortcuts.commands}</kbd> Commands</span></div>
    </section>
  {:else}
    {#if find.show}
      {#if phone}
        <div class="find-bar find-bar-phone" role="search" aria-label="Find in document">
          <div class="find-row">
            <label class="visually-hidden" for="document-find">Find in Markdown</label>
            <div class="find-field">
              <Icon name="search" size={20} />
              <input id="document-find" type="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" value={find.query} oninput={(event) => actions.findQuery(event.currentTarget.value)} onkeydown={actions.findKeydown} placeholder="Find in document" />
              <span class="find-count" aria-live="polite">{findStatus}</span>
            </div>
            <button type="button" class="find-icon" aria-label="Previous match" title="Previous match" disabled={!find.matches.length} onclick={() => actions.findMove(-1)}><span class="icon-flip"><Icon name="chevronDown" /></span></button>
            <button type="button" class="find-icon" aria-label="Next match" title="Next match" disabled={!find.matches.length} onclick={() => actions.findMove(1)}><Icon name="chevronDown" /></button>
            <button type="button" class="find-icon" aria-label="Replace options" aria-expanded={replaceOpen} aria-controls="find-replace-row" title="Replace options" onclick={() => (replaceOpen = !replaceOpen)}><Icon name="edit" /></button>
            <button type="button" class="find-icon" aria-label="Close Find" title="Close" onclick={actions.findClose}><Icon name="close" /></button>
          </div>
          {#if replaceOpen}
            <div class="find-row find-replace-row" id="find-replace-row">
              <input id="document-replace" autocomplete="off" autocapitalize="off" spellcheck="false" value={find.replacement} oninput={(event) => actions.findReplacement(event.currentTarget.value)} placeholder="Replace with" aria-label="Replace with" />
              <button type="button" class="find-text-button" title="Replace current match" disabled={!find.matches.length} onclick={actions.findReplace}>Replace</button>
              <button type="button" class="find-text-button" title="Replace all matches" disabled={!find.matches.length} onclick={actions.findReplaceAll}>Replace all</button>
            </div>
            <label class="find-option"><input type="checkbox" checked={find.caseSensitive} onchange={(event) => actions.findCaseSensitive(event.currentTarget.checked)} /> Match case</label>
          {/if}
        </div>
      {:else}
        <div class="find-bar" role="search" aria-label="Find in document">
          <label for="document-find">Find in Markdown</label>
          <input id="document-find" value={find.query} oninput={(event) => actions.findQuery(event.currentTarget.value)} onkeydown={actions.findKeydown} placeholder="Search this document" />
          <input id="document-replace" value={find.replacement} oninput={(event) => actions.findReplacement(event.currentTarget.value)} placeholder="Replace with" aria-label="Replace with" />
          <span class="find-count" aria-live="polite">{find.query ? (find.matches.length ? `${find.activeIndex + 1} of ${find.matches.length}` : 'No matches') : 'Type to search'}</span>
          <label class="find-option"><input type="checkbox" checked={find.caseSensitive} onchange={(event) => actions.findCaseSensitive(event.currentTarget.checked)} /> Match case</label>
          <button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!find.matches.length} onclick={() => actions.findMove(-1)}>↑</button>
          <button type="button" aria-label="Next match" title="Next match (Enter)" disabled={!find.matches.length} onclick={() => actions.findMove(1)}>↓</button>
          <button type="button" title="Replace current match" disabled={!find.matches.length} onclick={actions.findReplace}>Replace</button>
          <button type="button" title="Replace all matches" disabled={!find.matches.length} onclick={actions.findReplaceAll}>Replace all</button>
          <button type="button" aria-label="Close Find" title="Close (Esc)" onclick={actions.findClose}>×</button>
        </div>
      {/if}
    {/if}
    {#if phone}
      {#if model.previewError}
        <div class="preview-retry" role="alert"><span>{model.previewError}</span><button type="button" onclick={actions.retryPreview}>Retry preview</button></div>
      {/if}
      {#if compatibilityProblem}
        <button type="button" class="document-issues" class:document-issues-error={compatibility.errors > 0} aria-label={compatibility.label} title={compatibility.detail} onclick={actions.revealCompatibilityIssues}>
          <Icon name="warning" size={20} />
          <span>{compatibility.label}</span>
          <Icon name="chevronRight" size={20} />
        </button>
      {/if}
    {:else}
      {#if model.renderedViewVisible}
        <div class="preview-retry"><button type="button" onclick={actions.retryPreview}>Refresh preview</button></div>
      {/if}
      {#if model.previewError}
        <div class="preview-retry" role="alert"><span>{model.previewError}</span><button type="button" onclick={actions.retryPreview}>Retry preview</button></div>
      {/if}
      <div class="document-header">
        <div><span class="doc-type">MARKDOWN DOCUMENT</span><h1>{active.title}</h1></div>
        <div class="header-actions">
          <button type="button" onclick={actions.copySource}>Copy source</button>
          <button type="button" onclick={actions.exportHtml}>Export HTML</button>
          <button id="reader-focus-toggle" class="reader-focus-toggle" type="button" aria-pressed={model.readerFullscreen} title={model.readerFullscreen ? 'Exit reader focus (F11)' : 'Focus the rendered reader (F11)'} onclick={actions.toggleReaderFullscreen}>{model.readerFullscreen ? 'Exit focus' : 'Focus reader'}</button>
          <button class="compatibility-indicator" class:compatibility-off={model.compatibilityTarget === 'none'} class:compatibility-error={compatibility.errors > 0} class:compatibility-warning={compatibility.errors === 0 && compatibility.warnings > 0} class:compatibility-info={compatibility.errors === 0 && compatibility.warnings === 0 && compatibility.info > 0} type="button" aria-label={compatibility.label} title={compatibility.detail} onclick={actions.revealCompatibilityIssues}><span class="compatibility-indicator-dot" aria-hidden="true"></span><span>{compatibility.label}</span></button>
          {#if model.editing}<button id="toggle-source-drawer" type="button" aria-expanded={sourceViewVisible} aria-controls="view-mode-panel" title="Toggle source drawer (Ctrl+Alt+S)" onclick={actions.toggleSource}>{sourceViewVisible ? 'Hide source' : 'Show source'}</button>{/if}
        </div>
      </div>
    {/if}
    <div id="view-mode-panel" class="document-views" class:split={model.splitViewVisible} role="tabpanel" aria-label={`${model.effectiveViewMode} document view`} aria-labelledby={`${documentTabDomId(active.id)} view-${model.effectiveViewMode}-tab`} tabindex="0">
      {#if model.renderedViewVisible}
        <div class="rendered-pane" aria-busy={model.renderedViewBusy}>
          {#key `${active.id}:${model.renderResetToken}`}
            <MarkdownView
              html={active.html}
              source={active.source}
              renderedSource={active.renderedSource}
              renderedBlocks={active.blocks ?? []}
              sourceMap={active.sourceMap}
              profile={model.markdownProfile}
              spellcheckEnabled={model.spellcheckEnabled}
              spellcheckLocale={model.spellcheckLocale}
              editable={model.editing}
              rendering={model.renderedViewBusy}
              incrementalCommitMapId={model.incrementalCommitMapId}
              incrementalCommitSourceRange={model.incrementalCommitSourceRange}
              onIncrementalCommitConsumed={actions.incrementalCommitConsumed}
              highlightedMapIds={model.findMapIds}
              activeMapIds={model.activeFindMapIds}
              hoveredMapIds={model.hoveredMapIds}
              selectedMapIds={model.selectedMapIds}
              externalSourceSelection={model.externalSourceSelection}
              sourceSelectionActive={model.sourceSelectionActive}
              onMapReady={actions.mapReady}
              onMapHover={actions.mapHover}
              onMapSelect={actions.mapSelect}
              onBlockEdit={actions.blockEdit}
              onVisualDraftEdit={actions.visualDraftEdit}
              onVisualDraftCommit={actions.visualDraftCommit}
              onVisualStructureEdit={actions.visualStructureEdit}
              onVisualPaste={actions.visualPaste}
              onVisualEditRejected={actions.visualEditRejected}
              onDetailsSummaryEdit={actions.detailsSummaryEdit}
              onTableEdit={actions.tableEdit}
              onBlockMove={actions.blockMove}
              onBlockDelete={actions.blockDelete}
              onSlashCommand={actions.slashCommand}
              onRevealSource={actions.revealSource}
              documentId={active.id}
              headingSlugs={model.headingSlugs}
              allowRemoteImages={model.remoteImagesEnabled}
              onOpenLink={actions.openLink}
              onOpenMedia={actions.openMedia}
            />
          {/key}
        </div>
      {/if}
      {#if model.sourceEditorMounted}
        <div class="source-pane" class:source-hidden={!sourceViewVisible} aria-hidden={!sourceViewVisible} inert={!sourceViewVisible}>
          {#key `${active.id}:${active.meta.lineEnding}`}
            <MarkdownEditor
              source={active.source}
              sourceMap={active.sourceMap}
              lineEnding={active.meta.lineEnding}
              profile={model.markdownProfile}
              headingSlugs={model.headingSlugs}
              completionPaths={model.completionPaths}
              spellcheckEnabled={model.spellcheckEnabled}
              spellcheckLocale={model.spellcheckLocale}
              findMatches={find.matches}
              activeFindMatch={find.activeMatch}
              hoveredSourceSelection={model.hoveredSourceSelection}
              externalSourceSelection={model.externalSourceSelection}
              onHover={actions.sourceHover}
              onContextMenu={actions.sourceContextMenu}
              onOpenLink={actions.openLink}
              onChange={actions.sourceChange}
              onSelection={actions.sourceSelection}
              onPaste={actions.sourcePaste}
              onSourceSlashCommand={actions.sourceSlashCommand}
            />
          {/key}
        </div>
      {/if}
    </div>
  {/if}
  {#if model.loading}
    <DocumentLoading loading={model.loading} />
  {/if}
</main>
