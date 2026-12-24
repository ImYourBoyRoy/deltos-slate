import { spanTableFor } from './span-table';
import type { CompatibilityTarget, MarkdownProfile, RenderedSource } from './types';
import { applyTabRenderedSnapshot } from './document-tab-revision';
import type { RenderedSnapshot, Tab } from './app-shell';

export interface RenderedSnapshotCacheLimits {
  maxSnapshotsPerTab: number;
  maxHtmlChars: number;
  maxBytesPerTab?: number;
  maxTotalBytes?: number;
}

// Rough per-record serialized sizes (characters). The cache only needs a
// stable, slightly conservative weight to bound memory; serializing every
// snapshot to measure it re-walked the whole document on each cached render.
const FIXED_SNAPSHOT_OVERHEAD = 256;
const SPAN_CHARS = 160;
const HEADING_CHARS = 96;
const LINK_CHARS = 160;
const ISSUE_CHARS = 400;

function estimatedSerializedLength(snapshot: RenderedSnapshot): number {
  let total = FIXED_SNAPSHOT_OVERHEAD + snapshot.source.length + snapshot.html.length;
  // Packed native maps hold typed arrays, not objects; count spans without materialising them.
  total += spanTableFor(snapshot.sourceMap).length * SPAN_CHARS;
  total += snapshot.headings.length * HEADING_CHARS;
  total += snapshot.links.length * LINK_CHARS;
  total += snapshot.issues.length * ISSUE_CHARS;
  for (const block of snapshot.blocks ?? []) total += block.html.length + block.mapId.length + 24;
  return total;
}

const snapshotWeights = new WeakMap<RenderedSnapshot, number>();
function snapshotBytes(snapshot: RenderedSnapshot): number {
  let size = snapshotWeights.get(snapshot);
  if (size === undefined) {
    size = 2 * (snapshot.source.length + estimatedSerializedLength(snapshot));
    snapshotWeights.set(snapshot, size);
  }
  return size;
}

/**
 * Cache a bounded rendered revision for undo/redo and tab restoration.
 *
 * The cache stores already-produced renderer output. It never invokes the
 * renderer and keeps the eviction policy explicit so callers can preserve a
 * predictable memory ceiling.
 */
export function cacheRenderedSnapshot(
  cache: Map<string, RenderedSnapshot[]>,
  tabId: string,
  source: string,
  rendered: RenderedSource,
  profile: MarkdownProfile,
  compatibilityTarget: CompatibilityTarget,
  limits: RenderedSnapshotCacheLimits,
): void {
  if (rendered.html.length > limits.maxHtmlChars) return;

  const snapshot: RenderedSnapshot = {
    ...rendered,
    source,
    profile,
    compatibilityTarget,
  };
  const snapshots = cache.get(tabId) ?? [];
  const next = snapshots.filter((candidate) => candidate.source !== source
    || candidate.profile !== snapshot.profile
    || candidate.compatibilityTarget !== snapshot.compatibilityTarget);
  next.push(snapshot);

  let totalHtmlChars = 0;
  for (const candidate of next) totalHtmlChars += candidate.html.length;
  while (next.length > limits.maxSnapshotsPerTab || totalHtmlChars > limits.maxHtmlChars) {
    const removed = next.shift();
    totalHtmlChars -= removed?.html.length ?? 0;
  }
  let tabBytes = next.reduce((total, candidate) => total + snapshotBytes(candidate), 0);
  while (tabBytes > (limits.maxBytesPerTab ?? 32 * 1024 * 1024) && next.length) tabBytes -= snapshotBytes(next.shift()!);
  cache.delete(tabId);
  cache.set(tabId, next);
  let allBytes = Array.from(cache.values()).flat().reduce((total, candidate) => total + snapshotBytes(candidate), 0);
  for (const [id, candidates] of cache) {
    while (allBytes > (limits.maxTotalBytes ?? 64 * 1024 * 1024) && candidates.length) allBytes -= snapshotBytes(candidates.shift()!);
    if (!candidates.length) cache.delete(id);
    if (allBytes <= (limits.maxTotalBytes ?? 64 * 1024 * 1024)) break;
  }
}

export function renderedSnapshotFor(
  cache: Map<string, RenderedSnapshot[]>,
  tabId: string,
  source: string,
  profile: MarkdownProfile,
  compatibilityTarget: CompatibilityTarget,
): RenderedSnapshot | undefined {
  const snapshots = cache.get(tabId);
  if (!snapshots) return undefined;
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    const candidate = snapshots[index];
    if (candidate === undefined) continue;
    if (candidate.source === source
      && candidate.profile === profile
      && candidate.compatibilityTarget === compatibilityTarget) {
      return candidate;
    }
  }
  return undefined;
}

export function restoreRenderedSnapshot(
  tabs: readonly Tab[],
  tabId: string,
  snapshot: RenderedSnapshot | undefined,
): Tab[] {
  if (!snapshot) return [...tabs];
  return tabs.map((tab) => tab.id === tabId
    ? { ...tab, ...applyTabRenderedSnapshot(tab, snapshot) }
    : tab);
}
