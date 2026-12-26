import type { SpanTable } from './span-table';
export type ViewMode = 'rendered' | 'source' | 'split';
export type Theme = 'system' | 'light' | 'dark';
export type MarkdownProfile = 'github' | 'extended' | 'commonmarkStrict';
export type CompatibilityTarget = 'githubReadme' | 'none';
export type IssueScope = 'general' | 'profile' | 'compatibility';
export type PathGrantKind = 'document' | 'workspace' | 'import' | 'save' | 'asset-pick' | 'asset-drop';

export interface PathGrant {
  token: string;
  kind: PathGrantKind;
}

export interface Heading {
  level: number;
  text: string;
  slug: string;
}

export interface LinkInfo {
  target: string;
  label: string;
  kind: string;
  status: string;
  mapId?: string | undefined;
}

export interface Issue {
  code?: string;
  severity: string;
  scope?: IssueScope;
  target?: CompatibilityTarget;
  profile?: string;
  title: string;
  detail: string;
  learnMore?: string;
  mapId?: string | undefined;
  sourceByteStart?: number;
  sourceByteEnd?: number;
  fix?: IssueFix | undefined;
}

/** A source-preserving, revision-checked edit offered by local diagnostics. */
export interface IssueFix {
  label: string;
  from: number;
  to: number;
  replacement: string;
  expected: string;
  sourceHash?: string;
}

export type SourceMapAttribute = string | number | boolean;

export interface MappedSpan {
  mapId: string;
  kind: string;
  sourceByteStart: number;
  sourceByteEnd: number;
  attrs: Record<string, SourceMapAttribute>;
}

export interface SourceMap {
  version: number;
  sourceHash: string;
  /**
   * Native renders decode into typed arrays; `spans` builds the full object
   * array on first access. Prefer `spanTableFor(map)` (span-table.ts) for
   * indexed queries that do not materialise every span.
   */
  spans: MappedSpan[];
  /** Present on maps decoded from a native frame. */
  table?: SpanTable;
}

export interface DocumentMeta {
  path: string;
  fileName: string;
  bytes: number;
  encoding: string;
  lineEnding: string;
  finalNewline: boolean;
  modifiedAt?: string;
  profile: string;
}

export interface OpenedDocument {
  id: string;
  workspaceId?: string;
  title: string;
  source: string;
  html: string;
  revision: string;
  meta: DocumentMeta;
  headings: Heading[];
  links: LinkInfo[];
  issues: Issue[];
  sourceMap: SourceMap;
  blocks?: RenderedBlock[];
}

export type RenderedSource = Pick<OpenedDocument, 'html' | 'headings' | 'links' | 'issues' | 'sourceMap'> & {
  renderStrategy?: string;
  blocks?: RenderedBlock[];
};

export interface RenderedBlock {
  mapId: string;
  html: string;
}

/** What went into an exported bundle, and what stayed outside (`target (reason)`). */
export interface BundleReport {
  embedded: number;
  skipped: string[];
}

/** Outcome of a change in the workspace; paths are workspace-relative. */
export interface FileChange {
  relativePath: string;
  updated: string[];
  notUpdated: string[];
}

/** A folder a cloud storage app keeps in sync on this computer. */
export interface StorageLocation {
  id: string;
  label: string;
}

export interface FileNode {
  id: string;
  name: string;
  relativePath: string;
  isDirectory: boolean;
  children: FileNode[];
  /** Last-modified time of a file, seconds since the Unix epoch (absent for folders and when unknown). */
  modified?: number;
  /** File size in bytes (absent for folders). */
  size?: number;
}

export interface WorkspaceWarning {
  path: string;
  kind: string;
  message: string;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
  displayPath: string;
  root: FileNode;
  indexedFiles: number;
  indexing: boolean;
  scanDepth: number;
  truncated: boolean;
  warnings: WorkspaceWarning[];
  /** The phone's own documents, not a folder the user picked. */
  library?: boolean;
}

export interface RecoveryInfo {
  documentId: string;
  originalPath: string;
  savedAt: number;
  preview: string;
  sourceChars: number;
}

export interface RecoverySnapshot {
  documentId: string;
  originalPath: string;
  savedAt: number;
  source: string;
  baseRevision: string;
}

export interface SaveResult {
  revision: string;
  meta: DocumentMeta;
}

export interface ConflictResult {
  currentRevision: string;
  diskSource: string;
  diskMeta: DocumentMeta;
}

export interface AssetResult {
  assetId: string;
  dataUri: string;
  mime: string;
}

export interface StagedAssetResult {
  relativePath: string;
  cleanupToken: string;
}

export interface ConsolidateAssetsResult {
  source: string;
  copied: string[];
  missing: string[];
  skipped: string[];
}

export interface DroppedImageInfo {
  name: string;
  bytes: number;
  alreadyInAssetFolder: boolean;
}

export interface SearchResult {
  documentId: string;
  path: string;
  relativePath: string;
  title: string;
  snippet: string;
  line: number;
}

export type AssistantChatSuitability = 'unknown' | 'unverified' | 'embeddingOnly' | 'unsupported';

export interface OllamaModel {
  name: string;
  size?: number;
  modifiedAt?: string;
  family?: string;
  families: string[];
  parameterSize?: string;
  quantization?: string;
  contextLength?: number;
  embeddingLength?: number;
  requires?: string;
  license?: string;
  parameters?: string;
  capabilities: string[];
  chatSuitability: AssistantChatSuitability;
  showError?: string;
}

export interface OllamaDiscovery {
  endpoint: string;
  resolvedAddress: string;
  serverVersion?: string;
  refreshedAtUnix: number;
  models: OllamaModel[];
}

export interface OllamaModelTest {
  model: string;
  passed: boolean;
  message: string;
}

export interface OllamaGenerationOptions {
  temperature?: number | undefined;
  topP?: number | undefined;
  topK?: number | undefined;
  numCtx?: number | undefined;
  numPredict?: number | undefined;
  seed?: number | undefined;
}

export interface OllamaFeedback {
  model: string;
  content: string;
  thinking?: string;
  doneReason?: string;
  promptEvalCount?: number;
  evalCount?: number;
}
