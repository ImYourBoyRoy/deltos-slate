/**
 * Typed contracts between the application shell and DocumentSurface.
 *
 * DocumentSurface used to take 82 individual props. They are grouped here into
 * a read-only reactive `model` (a stable object of getters, so every field
 * keeps its own fine-grained dependency) and a stable `actions` object. The
 * props MarkdownView and MarkdownEditor receive are unchanged.
 */
import type { FindState } from './find-state.svelte';
import type { TextSelection } from './formatting';
import type { DocumentLoadingState } from './document-loading';
import type { MediaPreview } from './media-preview';
import type { SourceDocumentChange } from './source-sync';
import type { SlashCommand } from './slash';
import type { TableEditAction } from './table-edit';
import type { CompatibilityTarget, MarkdownProfile, ViewMode } from './types';
import type { VisualStructurePatch } from './visual-structure';

export interface CompatibilitySummary {
  label: string;
  detail: string;
  errors: number;
  warnings: number;
  info: number;
}

export interface DocumentSurfaceShortcuts {
  open: string;
  quickOpen: string;
  commands: string;
}

/** Reactive state the surface renders. Implement with getters, never snapshots. */
export interface DocumentSurfaceModel {
  readonly showWelcome: boolean;
  readonly recentDocuments: readonly string[];
  readonly shortcuts: DocumentSurfaceShortcuts;
  readonly find: FindState;
  readonly editing: boolean;
  readonly sourceViewVisible: boolean;
  readonly splitViewVisible: boolean;
  readonly effectiveViewMode: ViewMode;
  readonly renderedViewVisible: boolean;
  readonly renderedViewBusy: boolean;
  readonly sourceEditorMounted: boolean;
  /** Phone Raw view while not editing: the source is shown and selectable but not editable. */
  readonly sourceReadOnly: boolean;
  readonly readerFullscreen: boolean;
  readonly loading: DocumentLoadingState | null;
  readonly previewError: string | undefined;
  readonly markdownProfile: MarkdownProfile;
  readonly spellcheckEnabled: boolean;
  readonly spellcheckLocale: string;
  readonly completionPaths: string[];
  readonly remoteImagesEnabled: boolean;
  readonly findMapIds: string[];
  readonly activeFindMapIds: string[];
  readonly headingSlugs: string[];
  readonly hoveredMapIds: string[];
  readonly selectedMapIds: string[];
  readonly renderResetToken: number;
  readonly incrementalCommitMapId: string | undefined;
  readonly incrementalCommitSourceRange: TextSelection | undefined;
  readonly hoveredSourceSelection: TextSelection | null;
  readonly externalSourceSelection: TextSelection | null;
  /** The selection the rendered pane shows as the other pane's copy (Find, or a selection made in Raw). */
  readonly renderedMirrorSelection: TextSelection | null;
  readonly mirrorSourceSelection: TextSelection | null;
  readonly sourceSelectionActive: boolean;
  readonly compatibilityTarget: CompatibilityTarget;
  readonly compatibilitySummary: CompatibilitySummary;
}

export interface DocumentSurfaceActions {
  // Welcome / chrome
  openFile(): void;
  openFolder(): void;
  openRecent(path: string): void;
  retryPreview(): void;
  copySource(): void;
  exportHtml(): void;
  revealCompatibilityIssues(): void;
  toggleSource(): void;
  toggleReaderFullscreen(): void;
  // Find bar
  findKeydown(event: KeyboardEvent): void;
  findQuery(value: string): void;
  findReplacement(value: string): void;
  findCaseSensitive(checked: boolean): void;
  findMove(direction: 1 | -1): void;
  findClose(): void;
  findReplace(): void;
  findReplaceAll(): void;
  // Rendered pane (MarkdownView)
  incrementalCommitConsumed(mapId: string): void;
  mapReady(): void;
  mapHover(mapId: string | null): void;
  mapSelect(mapId: string | null, sourceSelection?: TextSelection): void;
  blockEdit(mapId: string, text: string, replacementMarkdown?: string): boolean;
  visualDraftEdit(mapId: string, selection: TextSelection, expectedMarkdown: string, replacementMarkdown: string): TextSelection | null;
  visualDraftCommit(): void;
  visualStructureEdit(patch: VisualStructurePatch): boolean;
  visualPaste(mapId: string, selection: TextSelection | null, html: string, plainText: string): void;
  visualEditRejected(message: string): void;
  detailsSummaryEdit(mapId: string, text: string): boolean;
  tableEdit(action: TableEditAction, mapId?: string): void;
  blockMove(movingMapId: string, targetMapId: string, position: 'before' | 'after'): void;
  blockDelete(mapId: string): void;
  slashCommand(mapId: string, command: SlashCommand, sourceSelection?: TextSelection): void;
  revealSource(mapId: string): void;
  openLink(target: string): void;
  openMedia(media: MediaPreview): void;
  // Source pane (MarkdownEditor)
  sourceHover(from: number | null, to: number | null): void;
  sourceContextMenu(from: number, to: number, clientX: number, clientY: number): void;
  sourceChange(changes: SourceDocumentChange[]): void;
  sourceSelection(from: number, to: number): void;
  sourcePaste(event: ClipboardEvent): void;
  sourceSlashCommand(command: SlashCommand, selection: TextSelection): void;
}
