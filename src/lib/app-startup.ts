import { normalizeRecentDocumentPaths } from './recent-documents';
import type { CompatibilityTarget, PathGrant, RecoveryInfo } from './types';

export interface NativeSettings {
  assetFolder: string;
  compatibilityTarget: CompatibilityTarget;
  recentDocuments: string[];
  editingEnabled: boolean | undefined;
}

export interface StartupHost {
  isNative: boolean;
  isDisposed(): boolean;
  /** Register every native event listener (independent of each other). */
  registerEvents(): Promise<void>;
  readSettings(): Promise<NativeSettings>;
  /** Apply the settings that affect how the first document opens. */
  applySettings(settings: Pick<NativeSettings, 'assetFolder' | 'compatibilityTarget' | 'editingEnabled'>): void;
  validateRecents(paths: string[]): Promise<string[]>;
  applyRecents(paths: string[]): void;
  readVersion(): Promise<string>;
  applyVersion(version: string): void;
  startupPaths(): Promise<PathGrant[]>;
  openStartupPaths(grants: PathGrant[]): Promise<void>;
  /** Runs the packaged acceptance harness when (and only when) it is enabled. */
  runAcceptance(): Promise<void>;
  listRecovery(): Promise<RecoveryInfo[]>;
  applyRecovery(items: RecoveryInfo[]): void;
  onNativeUnavailable(): void;
  scheduleUpdateCheck(): void;
}

/**
 * Merge recents validated in the background with paths opened while the
 * validation was still running, newest first and without duplicates.
 */
export function mergeRecentDocuments(current: readonly string[], validated: readonly string[]): string[] {
  const seen = new Set(current);
  return normalizeRecentDocumentPaths([...current, ...validated.filter((path) => !seen.has(path))]);
}

/**
 * Boot sequence. Everything independent runs concurrently, and a document
 * named on the command line starts opening as soon as the two things it needs
 * (the startup grants and the compatibility target) are known; recents
 * validation, the version lookup, listener registration and the recovery scan
 * no longer sit in front of it.
 */
export async function runAppStartup(host: StartupHost): Promise<void> {
  const events = host.registerEvents().catch(() => host.onNativeUnavailable());
  const settingsRead = host.readSettings();
  // The startup grants are read only once the listeners exist, so a
  // `startup-paths` or `menu-action` event emitted while booting is either
  // delivered or already part of the grants, never lost between the two.
  const grantsRead = host.isNative ? events.then(() => host.startupPaths()) : undefined;
  const versionRead = host.isNative ? host.readVersion() : undefined;
  const recoveryRead = host.isNative ? host.listRecovery() : undefined;
  // A rejected promise nobody awaits yet must not surface as unhandled.
  for (const pending of [grantsRead, versionRead, recoveryRead]) pending?.catch(() => undefined);

  const settings = await settingsRead;
  if (host.isDisposed()) return;
  host.applySettings(settings);

  const recents = normalizeRecentDocumentPaths(settings.recentDocuments);
  const recentsReady = (host.isNative && recents.length
    ? host.validateRecents(recents).then(normalizeRecentDocumentPaths).catch(() => recents)
    : Promise.resolve(recents)
  ).then((paths) => { if (!host.isDisposed()) host.applyRecents(paths); });

  if (!host.isNative) {
    host.applyVersion('0.0.0');
    await Promise.all([events, recentsReady]);
    return;
  }

  try {
    const grants = await grantsRead!;
    if (host.isDisposed()) return;
    await host.openStartupPaths(grants);
    if (host.isDisposed()) return;
    host.applyVersion(await versionRead!);
    if (host.isDisposed()) return;
    await host.runAcceptance();
    if (host.isDisposed()) return;
    host.applyRecovery(await recoveryRead!);
  } catch {
    host.onNativeUnavailable();
  }
  if (!host.isDisposed()) host.scheduleUpdateCheck();
  await Promise.all([events, recentsReady]);
}
