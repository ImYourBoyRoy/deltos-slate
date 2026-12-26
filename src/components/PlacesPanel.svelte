<script lang="ts">
  // ./src/components/PlacesPanel.svelte
  // Settings > Backup and sync: the places, how each is doing, and what the
  // user can do about it.
  import { onMount, tick } from 'svelte';
  import { decisionView, hasServer, PLACE_KINDS, resultText, statusOf, whereOf, type Place } from '../lib/places';
  import { places } from '../lib/places.svelte';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import PlaceDialog from './PlaceDialog.svelte';

  let editing = $state<{ place: Place | null } | null>(null);
  let confirming = $state<{ what: 'remove' | 'restore'; place: Place } | null>(null);
  let heading: HTMLElement | undefined = $state();

  onMount(() => {
    void places.load();
    return places.listen();
  });

  const TONE_ICONS: Record<string, IconName> = { good: 'checkCircle', busy: 'refresh', warning: 'warning', neutral: 'recent' };

  function describe(place: Place): string {
    return `${place.mode === 'sync' ? 'Keeps in sync with' : 'Backs up to'} ${whereOf(place)}`;
  }

  async function confirm(): Promise<void> {
    const request = confirming;
    confirming = null;
    if (!request) return;
    if (request.what === 'restore') {
      await places.restore(request.place);
    } else if (await places.remove(request.place.id)) {
      await tick();
      heading?.focus();
    }
  }
</script>

<div class="settings-section places">
  <h3 id="places-heading" tabindex="-1" bind:this={heading}>Backup and sync</h3>
  <p>Keep a copy of your documents on storage you own: a disk, a home server, or your own cloud. Nothing goes through us.</p>
  {#if places.inBackground && places.places.some((place) => place.auto)}<p class="dlg-note">Android decides when, usually about once an hour. It waits for a connection and enough battery.</p>{/if}

  {#if places.error}<p class="places-error" role="alert">{places.error}</p>{/if}
  {#if places.restored}
    {@const { folder, summary } = places.restored}
    <p class="places-note" role="status">
      {#if summary.outcome.type === 'failed'}The restore could not be finished. {summary.outcome.message}
      {:else if summary.outcome.type === 'stopped'}The restore was stopped.
      {:else}{summary.fetched === 1 ? '1 file was' : `${summary.fetched} files were`} restored.{/if}
      {#if summary.fetched > 0}{' '}You find {summary.fetched === 1 ? 'it' : 'them'} in “{folder}”.{/if}
      {#if summary.skippedTotal > 0}{' '}{summary.skippedTotal} could not be copied.{/if}
    </p>
  {/if}

  {#if places.places.length}
    <ul class="places-list" aria-labelledby="places-heading">
      {#each places.places as place (place.id)}
        {@const status = statusOf(place, places.now)}
        {@const result = place.running ? null : place.result}
        <li class="place" aria-label={place.name}>
          <div class="place-head">
            <h4>{place.name}</h4>
            <span class="place-where">{describe(place)}</span>
          </div>

          <div class="place-status" data-tone={status.tone}>
            <Icon name={TONE_ICONS[status.tone] ?? 'recent'} size={16} />
            <!-- Announced when a run starts and ends, not with every file. -->
            <span role="status" aria-live={place.running ? 'off' : 'polite'}>{status.text}</span>
          </div>
          {#if place.running}
            {#if place.running.phase === 'copying' && place.running.total > 0}
              <progress max={place.running.total} value={place.running.done} aria-label={`Progress of ${place.name}`}></progress>
            {:else}
              <progress aria-label={`Progress of ${place.name}`}></progress>
            {/if}
          {/if}

          {#if result?.outcome.type === 'failed'}
            <p class="place-problem">{result.outcome.message}</p>
          {:else if result?.outcome.type === 'decision'}
            {@const question = decisionView(result.outcome, place)}
            <div class="place-question" role="group" aria-label="Your answer is needed">
              <p>{question.text}</p>
              <div class="place-actions">
                <button type="button" class="secondary-button" onclick={() => places.run(place.id, 'bringBack')}>{question.keep}</button>
                {#if question.remove}<button type="button" class="secondary-button danger-button" onclick={() => places.run(place.id, 'delete')}>{question.remove}</button>{/if}
              </div>
            </div>
          {/if}
          {#if result}
            {@const text = resultText(result, place.mode)}
            {#if text}<p class="place-result">{text}</p>{/if}
            {#if result.conflicts.length}
              <details>
                <summary>{result.conflicts.length === 1 ? '1 document was' : `${result.conflicts.length} documents were`} changed on both sides. You have both versions.</summary>
                <ul>{#each result.conflicts as path (path)}<li>{path}</li>{/each}</ul>
              </details>
            {/if}
            {#if result.skippedTotal}
              <details>
                <summary>{result.skippedTotal === 1 ? '1 file was' : `${result.skippedTotal} files were`} left out</summary>
                <ul>
                  {#each result.skipped as item, index (index)}<li><strong>{item.path || 'Documents'}</strong> {item.reason}</li>{/each}
                  {#if result.skippedTotal > result.skipped.length}<li>and {result.skippedTotal - result.skipped.length} more</li>{/if}
                </ul>
              </details>
            {/if}
          {/if}

          <div class="place-actions">
            {#if place.running}
              <button type="button" class="secondary-button" aria-label={`Stop ${place.name}`} onclick={() => places.stop(place.id)}>Stop</button>
            {:else}
              <button type="button" class="secondary-button" aria-label={`${place.mode === 'sync' ? 'Sync' : 'Back up'} ${place.name} now`} onclick={() => places.run(place.id)}>{place.mode === 'sync' ? 'Sync now' : 'Back up now'}</button>
              <button type="button" class="secondary-button" aria-label={`Restore from ${place.name}`} onclick={() => { confirming = { what: 'restore', place }; }}>Restore…</button>
              <button type="button" class="secondary-button" aria-label={`Change ${place.name}`} onclick={() => { editing = { place }; }}>Change…</button>
              <button type="button" class="secondary-button" aria-label={`Remove ${place.name}`} onclick={() => { confirming = { what: 'remove', place }; }}>Remove…</button>
            {/if}
          </div>
          <label class="place-check"><input type="checkbox" checked={place.auto} onchange={(event) => places.setAuto(place, event.currentTarget.checked, place.wifiOnly)} /><span>{places.inBackground ? 'Automatically, also while the app is closed' : 'Automatically, while the app is open'}</span></label>
          {#if places.hasWifiChoice && place.auto}
            <label class="place-check"><input type="checkbox" checked={place.wifiOnly} onchange={(event) => places.setAuto(place, place.auto, event.currentTarget.checked)} /><span>Not on mobile data</span></label>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <button type="button" class="secondary-button" onclick={() => { editing = { place: null }; }}>{places.places.length ? 'Add another place…' : 'Set up a backup…'}</button>
</div>

{#if editing}
  <PlaceDialog place={editing.place} offers={places} onClose={() => { editing = null; void places.load(); }} />
{/if}

{#if confirming}
  {@const { what, place } = confirming}
  <Dialog id="place-confirm" class="dlg" labelledby="place-confirm-title" describedby="place-confirm-text" onClose={() => { confirming = null; }}>
    <DialogHeader id="place-confirm-title" title={what === 'remove' ? `Remove “${place.name}”?` : `Restore from “${place.name}”?`} />
    <div class="dlg-body">
      <p id="place-confirm-text" class="dlg-text">
        {#if what === 'remove'}
          Your documents stay where they are, on this device and {hasServer(place.kind) || place.kind === 'folder' ? `at the ${PLACE_KINDS.find((kind) => kind.id === place.kind)?.name.toLowerCase()}` : `in ${PLACE_KINDS.find((kind) => kind.id === place.kind)?.name}`}. They are just no longer {place.mode === 'sync' ? 'kept in sync' : 'backed up'}{place.hasSecret ? `, and the saved ${place.kind === 'googleDrive' ? 'sign-in' : 'password'} is deleted` : ''}.
        {:else}
          Everything there is copied into a new folder {places.hasFolders ? 'that you choose the location of' : 'in My documents'}. Your current documents do not change.
        {/if}
      </p>
    </div>
    <div class="dlg-actions">
      <button type="button" class="secondary-button" data-autofocus onclick={() => { confirming = null; }}>Cancel</button>
      <button type="button" class={what === 'remove' ? 'secondary-button danger-button' : 'primary-button'} onclick={confirm}>{what === 'remove' ? 'Remove' : 'Restore'}</button>
    </div>
  </Dialog>
{/if}
