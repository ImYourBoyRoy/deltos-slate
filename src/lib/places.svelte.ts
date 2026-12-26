// ./src/lib/places.svelte.ts
// The list of places as the settings show it. The runs happen in Rust and go
// on without this; it only listens while the panel is open.

import { invokeErrorMessage } from './invoke-error';
import { isTauri, onAppEvent } from './ipc';
import { placesIpc, type Answer, type Place, type Progress, type Summary } from './places';

export interface Restored { id: string; folder: string; summary: Summary }

class PlacesStore {
  places = $state<Place[]>([]);
  hasFolders = $state(true);
  hasWifiChoice = $state(false);
  inBackground = $state(false);
  hasGoogle = $state(false);
  hasIcloud = $state(false);
  loaded = $state(false);
  error = $state<string | null>(null);
  restored = $state<Restored | null>(null);
  /** For "4 minutes ago". */
  now = $state(Date.now());

  #loads = 0;

  async load(): Promise<void> {
    if (!isTauri) {
      this.loaded = true;
      return;
    }
    const load = ++this.#loads;
    try {
      const list = await placesIpc.list();
      if (load !== this.#loads) return;
      this.places = list.places;
      this.hasFolders = list.hasFolders;
      this.hasWifiChoice = list.hasWifiChoice;
      this.inBackground = list.inBackground;
      this.hasGoogle = list.hasGoogle;
      this.hasIcloud = list.hasIcloud;
      this.now = Date.now();
    } catch (error) {
      this.error = invokeErrorMessage(error);
    } finally {
      this.loaded = true;
    }
  }

  /** Follow the runs until the returned function is called. */
  listen(): () => void {
    const stops = [
      onAppEvent<{ id: string } & Progress>('place-progress', ({ id, ...progress }) => {
        const place = this.places.find((entry) => entry.id === id);
        if (place) place.running = progress;
      }),
      onAppEvent('place-changed', () => void this.load()),
      onAppEvent<Restored>('place-restored', (restored) => { this.restored = restored; }),
    ];
    const clock = setInterval(() => { this.now = Date.now(); }, 30_000);
    return () => {
      clearInterval(clock);
      for (const stop of stops) void stop.then((unlisten) => unlisten());
    };
  }

  /** Do something and show what went wrong. Returns whether it worked. */
  async attempt(action: () => Promise<unknown>): Promise<boolean> {
    this.error = null;
    try {
      await action();
      return true;
    } catch (error) {
      this.error = invokeErrorMessage(error);
      return false;
    }
  }

  run(id: string, answer: Answer = 'ask') { return this.attempt(() => placesIpc.run(id, answer)); }
  stop(id: string) { return this.attempt(() => placesIpc.cancel(id)); }

  async remove(id: string): Promise<boolean> {
    const removed = await this.attempt(() => placesIpc.remove(id));
    await this.load();
    return removed;
  }

  async setAuto(place: Place, auto: boolean, wifiOnly: boolean): Promise<void> {
    await this.attempt(() => placesIpc.setAuto(place.id, auto, wifiOnly));
    await this.load();
  }

  async restore(place: Place): Promise<void> {
    this.restored = null;
    await this.attempt(async () => {
      const folder = this.hasFolders ? await placesIpc.pickFolder('Choose where to put the restored documents') : null;
      if (this.hasFolders && !folder) return;
      await placesIpc.restore(place.id, folder?.token ?? null);
    });
  }
}

export const places = new PlacesStore();
