import type { Update } from '@tauri-apps/plugin-updater';
import { isTauri } from './ipc';
import { invokeErrorMessage } from './invoke-error';
import {
  checkForAppUpdate,
  formatVersionLabel,
  installAppUpdate,
  setDismissedUpdateVersion,
  shouldShowUpdateBanner,
  updaterErrorMessage,
  type UpdateUiState,
} from './updater';

export const AUTOMATIC_UPDATE_RETRY_DELAYS_MS = [1500, 6000, 20_000] as const;

export interface UpdaterHost {
  setStatus(message: string): void;
  showAbout(): void;
  hideAbout(): void;
  /** Tab ids with unsaved edits right now. */
  dirtyTabIds(): string[];
  /** Commit a focused visual block; false when an IME composition blocks it. */
  flushPendingVisualEdit(): boolean;
  /** Resolve once in-flight Save / Save As operations have settled. */
  settleSaves(): Promise<void>;
  /** Let the shell publish state produced by a just-committed edit. */
  nextTick(): Promise<void>;
  /** Write recovery snapshots for the given tabs. */
  drainRecovery(tabIds: string[]): Promise<void>;
}

export interface UpdaterApi {
  check: typeof checkForAppUpdate;
  install: typeof installAppUpdate;
}

const defaultApi: UpdaterApi = { check: checkForAppUpdate, install: installAppUpdate };

/**
 * Signed-update lifecycle: quiet/manual checks, the banner, the install
 * confirmations, and progress. It owns only updater state; everything that
 * touches documents goes through the injected host.
 */
export class UpdaterController {
  checkState = $state<UpdateUiState>('idle');
  pending = $state.raw<Update | undefined>();
  progress = $state(0);
  errorMessage = $state<string | undefined>();
  showBanner = $state(false);
  showConfirm = $state(false);
  showDirtyWarn = $state(false);
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #host: UpdaterHost;
  readonly #api: UpdaterApi;
  readonly #desktop: boolean;

  constructor(host: UpdaterHost, api: UpdaterApi = defaultApi, desktop: boolean = isTauri) {
    this.#host = host;
    this.#api = api;
    this.#desktop = desktop;
  }

  get installing(): boolean {
    return this.checkState === 'installing';
  }

  get dirtyCount(): number {
    return this.#host.dirtyTabIds().length;
  }

  async check(options?: { quiet?: boolean; manual?: boolean }): Promise<void> {
    const quiet = options?.quiet === true;
    const manual = options?.manual === true || !quiet;
    if (!this.#desktop) {
      if (manual) {
        this.checkState = 'error';
        this.#host.setStatus('Update checks are available in the desktop build');
      }
      return;
    }
    if (this.checkState === 'checking' || this.checkState === 'installing') return;
    this.checkState = 'checking';
    this.progress = 0;
    this.errorMessage = undefined;
    const previous = this.pending;
    const result = await this.#api.check({ quiet, previous });
    if (result.state === 'error' && previous) {
      // A transient check failure must not strand an update that was already
      // ready to install. checkForAppUpdate keeps that resource open on error.
      this.pending = previous;
      this.checkState = 'available';
      this.showBanner = shouldShowUpdateBanner(previous.version);
      if (manual && result.message) this.#host.setStatus(result.message);
      if (manual) this.#host.showAbout();
      return;
    }
    this.pending = result.update;
    this.checkState = result.state;
    if (result.state === 'available' && result.update) {
      this.showBanner = shouldShowUpdateBanner(result.update.version);
      if (result.message && (manual || !quiet)) this.#host.setStatus(result.message);
    } else if (result.state === 'current') {
      this.showBanner = false;
      if (manual) this.#host.setStatus(result.message);
    } else if (result.state === 'error') {
      this.errorMessage = result.message || undefined;
      if (manual && result.message) this.#host.setStatus(result.message);
    }
    if (manual) this.#host.showAbout();
  }

  /** Quiet startup check with bounded retries while the window is hidden or offline. */
  scheduleAutomaticCheck(attempt = 0): void {
    if (!this.#desktop || attempt >= AUTOMATIC_UPDATE_RETRY_DELAYS_MS.length) return;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = setTimeout(async () => {
      this.#timer = undefined;
      if (document.visibilityState === 'hidden') {
        this.scheduleAutomaticCheck(attempt + 1);
        return;
      }
      await this.check({ quiet: true });
      if (this.checkState === 'error') this.scheduleAutomaticCheck(attempt + 1);
    }, AUTOMATIC_UPDATE_RETRY_DELAYS_MS[attempt]);
  }

  promptInstall(): void {
    if (!this.pending || this.checkState === 'installing') return;
    this.#host.hideAbout();
    this.errorMessage = undefined;
    if (this.#host.dirtyTabIds().length > 0) {
      this.showDirtyWarn = true;
      this.showConfirm = false;
      return;
    }
    this.showDirtyWarn = false;
    this.showConfirm = true;
  }

  dismissBanner(): void {
    if (this.pending) setDismissedUpdateVersion(this.pending.version);
    this.showBanner = false;
    this.errorMessage = undefined;
  }

  closeConfirm(): void {
    this.showConfirm = false;
  }

  closeDirtyWarning(): void {
    if (this.checkState !== 'installing') this.showDirtyWarn = false;
  }

  async #protectDirtyTabs(tabIds: string[]): Promise<boolean> {
    if (!tabIds.length) return true;
    this.#host.setStatus('Saving recovery snapshots before update…');
    try {
      await this.#host.drainRecovery(tabIds);
      return true;
    } catch (error) {
      this.checkState = 'available';
      this.#host.setStatus(`Could not protect unsaved edits: ${invokeErrorMessage(error)}`);
      this.showDirtyWarn = true;
      return false;
    }
  }

  async confirmInstall(): Promise<void> {
    const update = this.pending;
    if (!update || this.checkState === 'installing') return;
    if (!this.#host.flushPendingVisualEdit()) return;
    this.checkState = 'installing';
    try {
      await this.#host.settleSaves();
    } catch (error) {
      this.checkState = 'available';
      this.errorMessage = invokeErrorMessage(error);
      return;
    }
    await this.#host.nextTick();
    const dirty = this.#host.dirtyTabIds();
    if (dirty.length) {
      this.showConfirm = false;
      this.showDirtyWarn = true;
      this.checkState = 'installing';
      this.progress = 0;
      if (!await this.#protectDirtyTabs(dirty)) return;
    }
    this.showConfirm = false;
    this.showDirtyWarn = false;
    this.checkState = 'installing';
    this.progress = 0;
    this.errorMessage = undefined;
    this.#host.setStatus('Downloading signed update…');
    try {
      const outcome = await this.#api.install(update, {
        confirmed: true,
        onProgress: (percent) => {
          this.progress = percent;
          this.#host.setStatus(percent >= 100
            ? 'Installing signed update…'
            : percent > 0
              ? `Downloading signed update… ${percent}%`
              : 'Downloading signed update…');
        },
      });
      this.checkState = 'current';
      this.pending = undefined;
      this.showBanner = false;
      this.#host.setStatus(outcome.relaunched
        ? 'Update installed. Restarting…'
        : 'Update installed. Restart Markdown Desktop to finish.');
    } catch (error) {
      // Keep the signed update resource and confirmation available so a
      // transient network/installer failure is retryable from the same UI.
      this.checkState = 'available';
      this.pending = update;
      this.showBanner = shouldShowUpdateBanner(update.version);
      this.errorMessage = updaterErrorMessage(error);
      this.showConfirm = true;
      this.#host.setStatus(`Could not install ${formatVersionLabel(update.version)}: ${this.errorMessage}`);
    }
  }

  dispose(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.pending) void this.pending.close().catch(() => undefined);
  }
}
