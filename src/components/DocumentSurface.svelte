<script lang="ts">
  import type { Tab } from '../lib/app-shell';
  import type { DocumentSurfaceActions, DocumentSurfaceModel } from '../lib/document-surface';
  import { layout } from '../lib/layout-policy.svelte';
  import { recentDocumentSummary } from '../lib/recent-documents';
  import Icon from './Icon.svelte';
  import MarkdownEditor from './MarkdownEditor.svelte';
  import MarkdownView from './MarkdownView.svelte';
  import DocumentLoading from './DocumentLoading.svelte';
  import WelcomeScreen from './WelcomeScreen.svelte';
  import ReadingQuickControls from './ReadingQuickControls.svelte';
  import ReaderRuntime from './ReaderRuntime.svelte';
  import { reader } from '../lib/reader-state.svelte';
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
  // On desktop the breadcrumb and the tab already name the file; when the
  // document opens with its own H1 that is a third and fourth repeat, so the
  // header keeps only the quiet status, the reading meta and the menu.
  const showHeaderTitle = $derived(
    phone || !active || !/^\s*(?:<!--[\s\S]*?-->\s*)*<h1[\s>]/i.test(active.html ?? ''),
  );
  // Phone find bar: the replace field sits behind a toggle.
  let replaceOpen = $state(false);
  // Only a problem earns space in the phone chrome.
  const compatibilityProblem = $derived(
    model.compatibilityTarget !== 'none' && (compatibility.errors > 0 || compatibility.warnings > 0),
  );
  // The article element of the current render: the reading runtime attaches to it.
  let readerHost = $state.raw<HTMLElement | null>(null);
  let readerTick = $state(0);
  function rendered(host: HTMLElement) {
    readerHost = host;
    readerTick += 1;
  }
  // Desktop header: one quiet "More" menu replaces the row of action chips.
  let menuOpen = $state(false);
  let menuWrap = $state<HTMLElement>();
  let menuTrigger = $state<HTMLButtonElement>();

  function closeMenu(restoreFocus = false) {
    menuOpen = false;
    if (restoreFocus) queueMicrotask(() => menuTrigger?.focus());
  }

  /** Run a menu command. Focus returns to the trigger first, so a command that
   *  remembers the focused control (reader focus) can restore it afterwards. */
  function fromMenu(run: () => void) {
    menuOpen = false;
    menuTrigger?.focus();
    run();
  }

  function menuItems(): HTMLElement[] {
    return menuWrap ? [...menuWrap.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')] : [];
  }

  function focusFirstItem(node: HTMLElement) {
    queueMicrotask(() => node.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
  }

  function handleMenuKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = menuItems();
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  function handleTriggerKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' && !menuOpen) {
      event.preventDefault();
      menuOpen = true;
    }
  }

  function handleMenuFocusout(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && menuWrap && !menuWrap.contains(next)) menuOpen = false;
  }

  $effect(() => {
    if (!menuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (menuWrap && !menuWrap.contains(event.target as Node)) menuOpen = false;
    };
    window.addEventListener('pointerdown', onPointer, true);
    return () => window.removeEventListener('pointerdown', onPointer, true);
  });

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
        <button class="primary-button" type="button" onclick={actions.openFile}><Icon name="folder" size={22} /><span>Open file</span></button>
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
    <WelcomeScreen
      recentDocuments={model.recentDocuments}
      shortcuts={model.shortcuts}
      onOpenFile={actions.openFile}
      onOpenFolder={actions.openFolder}
      onOpenRecent={actions.openRecent}
    />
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
          <label class="visually-hidden" for="document-find">Find in Markdown</label>
          <input id="document-find" value={find.query} oninput={(event) => actions.findQuery(event.currentTarget.value)} onkeydown={actions.findKeydown} placeholder="Search this document" />
          <input id="document-replace" value={find.replacement} oninput={(event) => actions.findReplacement(event.currentTarget.value)} placeholder="Replace with" aria-label="Replace with" />
          <span class="find-count" aria-live="polite">{find.query ? (find.matches.length ? `${find.activeIndex + 1} of ${find.matches.length}` : 'No matches') : ''}</span>
          <label class="find-option"><input type="checkbox" checked={find.caseSensitive} onchange={(event) => actions.findCaseSensitive(event.currentTarget.checked)} /> Match case</label>
          <button type="button" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!find.matches.length} onclick={() => actions.findMove(-1)}><Icon name="arrowUp" size={14} strokeWidth={2} /></button>
          <button type="button" aria-label="Next match" title="Next match (Enter)" disabled={!find.matches.length} onclick={() => actions.findMove(1)}><Icon name="arrowDown" size={14} strokeWidth={2} /></button>
          <button type="button" title="Replace current match" disabled={!find.matches.length} onclick={actions.findReplace}>Replace</button>
          <button type="button" title="Replace all matches" disabled={!find.matches.length} onclick={actions.findReplaceAll}>Replace all</button>
          <button type="button" aria-label="Close Find" title="Close (Esc)" onclick={actions.findClose}><Icon name="close" size={14} strokeWidth={2} /></button>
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
      {#if model.previewError}
        <div class="preview-retry" role="alert"><span>{model.previewError}</span><button type="button" onclick={actions.retryPreview}>Retry preview</button></div>
      {/if}
      <div class="document-header" class:split={model.splitViewVisible}>
        <div class="document-header-inner">
          {#if showHeaderTitle}<h1>{active.title}</h1>{/if}
          {#if reader.summary}<span class="document-meta" title="Estimated reading time and progress">{reader.summary}</span>{/if}
          <div class="header-actions">
            <button class="compatibility-indicator" class:compatibility-off={model.compatibilityTarget === 'none'} class:compatibility-error={compatibility.errors > 0} class:compatibility-warning={compatibility.errors === 0 && compatibility.warnings > 0} class:compatibility-info={compatibility.errors === 0 && compatibility.warnings === 0 && compatibility.info > 0} type="button" aria-label={compatibility.label} title={compatibility.detail} onclick={actions.revealCompatibilityIssues}><span class="compatibility-indicator-dot" aria-hidden="true"></span><span class="compatibility-indicator-label">{compatibility.label}</span></button>
            <div class="doc-menu-wrap" bind:this={menuWrap} onkeydown={handleMenuKeydown} onfocusout={handleMenuFocusout} role="presentation">
              <button id="document-more-trigger" class="doc-more" type="button" bind:this={menuTrigger} aria-label="Document actions" title="Document actions" aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? 'document-more-menu' : undefined} onclick={() => (menuOpen = !menuOpen)} onkeydown={handleTriggerKeydown}><Icon name="more" size={20} strokeWidth={2.25} /></button>
              {#if menuOpen}
                <div id="document-more-menu" class="doc-menu" role="menu" aria-label="Document actions" tabindex="-1" use:focusFirstItem>
                  <button type="button" role="menuitem" onclick={() => fromMenu(actions.copySource)}><Icon name="copy" size={16} /><span>Copy source</span></button>
                  <button type="button" role="menuitem" onclick={() => fromMenu(actions.exportHtml)}><Icon name="download" size={16} /><span>Export HTML</span></button>
                  <button id="reader-focus-toggle" type="button" role="menuitem" title={model.readerFullscreen ? 'Exit reader focus (F11)' : 'Focus the rendered reader (F11)'} onclick={() => fromMenu(actions.toggleReaderFullscreen)}><Icon name="reader" size={16} /><span>{model.readerFullscreen ? 'Exit focus' : 'Focus reader'}</span><kbd aria-hidden="true">F11</kbd></button>
                  {#if model.editing}
                    <button id="toggle-source-drawer" type="button" role="menuitem" title="Toggle source drawer (Ctrl+Alt+S)" onclick={() => fromMenu(actions.toggleSource)}><Icon name="source" size={16} /><span>{sourceViewVisible ? 'Hide source' : 'Show source'}</span></button>
                  {/if}
                  <div class="doc-menu-sep" role="separator"></div>
                  {#if model.renderedViewVisible && reader.canFold && !model.editing}
                    <button type="button" role="menuitem" onclick={() => fromMenu(() => reader.collapseAll())}><Icon name="chevronRight" size={16} /><span>Collapse all sections</span></button>
                    <button type="button" role="menuitem" disabled={reader.foldedCount === 0} onclick={() => fromMenu(() => reader.expandAll())}><Icon name="chevronDown" size={16} /><span>Expand all sections</span></button>
                  {/if}
                  {#if model.renderedViewVisible}
                    <button type="button" role="menuitem" onclick={() => fromMenu(actions.retryPreview)}><Icon name="refresh" size={16} /><span>Refresh preview</span></button>
                  {/if}
                  <button type="button" role="menuitem" title={compatibility.detail} onclick={() => fromMenu(actions.revealCompatibilityIssues)}><Icon name="warning" size={16} /><span>Compatibility report</span></button>
                  {#if model.renderedViewVisible && !model.editing}
                    <div class="doc-menu-sep" role="separator"></div>
                    <ReadingQuickControls />
                  {/if}
                </div>
              {/if}
            </div>
          </div>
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
              externalSourceSelection={model.renderedMirrorSelection}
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
              onRendered={rendered}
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
              readOnly={model.sourceReadOnly}
              findMatches={find.matches}
              activeFindMatch={find.activeMatch}
              hoveredSourceSelection={model.hoveredSourceSelection}
              externalSourceSelection={model.externalSourceSelection}
              mirrorSelection={model.mirrorSourceSelection}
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
    <ReaderRuntime
      documentId={active.id}
      path={active.meta.path}
      source={active.source}
      host={readerHost}
      renderTick={readerTick}
      editing={model.editing}
      visible={model.renderedViewVisible}
      {find}
      findMapIds={model.findMapIds}
      activeFindMapIds={model.activeFindMapIds}
    />
    {#if model.renderedViewVisible}
      <div class="reader-progress" aria-hidden="true" style:transform={`scaleX(${reader.progress})`}></div>
      {#if reader.canContinue}
        <div class="reader-continue" role="group" aria-label="Reading position">
          <button type="button" class="reader-continue-action" onclick={() => reader.continueReading()}>Continue where you left off</button>
          <button type="button" class="reader-continue-dismiss" aria-label="Stay at the top" title="Stay at the top" onclick={() => reader.dismissContinue()}><Icon name="close" size={16} /></button>
        </div>
      {/if}
    {/if}
  {/if}
  {#if model.loading}
    <DocumentLoading loading={model.loading} />
  {/if}
</main>
