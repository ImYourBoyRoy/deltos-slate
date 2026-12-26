<script lang="ts">
  // ./src/components/PlaceDialog.svelte
  // Set up or change a place in small steps: what kind, how to connect, which
  // folder, and what to do with it. The password goes to Rust with "Test
  // connection" and is forgotten here right after; later steps use a session.
  import { onMount, tick, untrack } from 'svelte';
  import { invokeErrorMessage } from '../lib/invoke-error';
  import { isTauri, listStorageLocations } from '../lib/ipc';
  import {
    canUseFolder, childFolder, hasServer, isUnprotected, kindsFor, missingForConnect, PLACE_MODES, placesIpc, suggestName,
    type Connected, type Draft, type Folders, type Picked, type Place, type PlaceKind, type PlacesList, type Protection, type Untrusted,
  } from '../lib/places';
  import type { StorageLocation } from '../lib/types';
  import Dialog from './Dialog.svelte';
  import DialogHeader from './DialogHeader.svelte';
  import Icon from './Icon.svelte';
  import SegmentedControl from './SegmentedControl.svelte';

  interface Props {
    /** The place to change, or null for a new one. */
    place: Place | null;
    /** What this device and this build can do. */
    offers: Omit<PlacesList, 'places'>;
    onClose: () => void;
  }
  let { place, offers, onClose }: Props = $props();
  const { hasFolders, hasWifiChoice, inBackground } = untrack(() => offers);

  type Step = 'kind' | 'connect' | 'folder' | 'options';
  // The dialog is made anew for every place, so the first value is the one.
  const old = untrack(() => place);
  const kinds = kindsFor(untrack(() => offers));

  let step = $state<Step>(old ? 'connect' : 'kind');
  let kind = $state<PlaceKind>(old?.kind ?? kinds[0]!.id);
  let address = $state(old?.address ?? '');
  let user = $state(old?.user ?? '');
  let protection = $state<Protection>(old?.protection ?? 'encrypted');
  let allowInsecure = $state(false);
  let signIn = $state<'password' | 'key'>('password');
  let password = $state('');
  let privateKey = $state('');
  let passphrase = $state('');
  let keyFile = $state<Picked | null>(null);
  let localFolder = $state<Picked | null>(null);
  let locations = $state<StorageLocation[]>([]);

  let session = $state('');
  let server = $state<Untrusted | null>(null);
  let folders = $state<Folders | null>(null);
  let newFolder = $state('');
  let source = $state<Picked | null>(null);
  let mode = $state(old?.mode ?? 'backup');
  let name = $state(old?.name ?? '');
  let auto = $state(old?.auto ?? true);
  let wifiOnly = $state(old?.wifiOnly ?? true);

  /** The server said that it can't encrypt. */
  let cannotEncrypt = $state(false);
  /** Google's sign-in is open in the browser. */
  let signingIn = $state(false);

  let busy = $state(false);
  let error = $state<string | null>(null);
  let body: HTMLElement | undefined = $state();

  const steps = $derived<Step[]>([
    ...(old ? [] : ['kind' as const]),
    'connect',
    ...(kind === 'folder' ? [] : ['folder' as const]),
    'options',
  ]);
  const TITLES: Record<Step, string> = {
    kind: 'Where do you want to keep a copy?',
    connect: 'Connect',
    folder: 'Choose a folder there',
    options: 'What should happen?',
  };
  const draft = $derived<Draft>({
    place: old?.id ?? null,
    kind,
    address,
    user,
    protection,
    allowInsecure,
    secret: signIn === 'key' && kind === 'sftp'
      ? { privateKey: privateKey || undefined, passphrase: passphrase || undefined }
      : { password: password || undefined },
    keyToken: signIn === 'key' && kind === 'sftp' ? keyFile?.token ?? null : null,
    folderToken: localFolder?.token ?? null,
  });
  const unprotected = $derived(isUnprotected(draft) || (kind === 'smb' && cannotEncrypt));
  const folderLabel = $derived(localFolder?.label ?? (old?.kind === 'folder' ? old.folder : ''));

  onMount(() => {
    if (hasFolders && isTauri) void listStorageLocations().then((found) => { locations = found; }, () => undefined);
  });

  function forgetSecrets(): void {
    password = '';
    privateKey = '';
    passphrase = '';
  }

  async function go(next: Step): Promise<void> {
    step = next;
    // The work that led here is over, and a disabled button takes no focus.
    busy = false;
    error = null;
    server = null;
    await tick();
    const target = body?.querySelector<HTMLElement>('input:checked, input:not([type="checkbox"]), button, select');
    (target ?? body)?.focus();
  }

  function back(): void {
    const previous = steps[steps.indexOf(step) - 1];
    if (server) { server = null; error = null; } else if (previous) void go(previous);
  }

  /** One thing at a time, with its problem shown in the dialog. */
  async function work(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    try {
      await action();
    } catch (problem) {
      error = invokeErrorMessage(problem);
    } finally {
      busy = false;
    }
  }

  async function connected(result: Connected): Promise<void> {
    if (result.state === 'unprotected') {
      cannotEncrypt = true;
      await tick();
      const box = body?.querySelector<HTMLElement>('.place-identity');
      box?.scrollIntoView({ block: 'nearest' });
      box?.querySelector('input')?.focus();
      return;
    }
    session = result.session;
    if (result.state === 'trust') {
      server = result.server;
      await tick();
      body?.focus();
      return;
    }
    forgetSecrets();
    if (!name) name = suggestName(kind, result.address, folderLabel);
    if (kind === 'folder') return go('options');
    const samePlace = old && old.address === result.address && old.folder;
    try {
      folders = await placesIpc.browse(session, samePlace || result.folder);
    } catch (problem) {
      // The folder used before may be gone. Start where the server starts.
      if (!samePlace) throw problem;
      folders = await placesIpc.browse(session, result.folder);
    }
    await go('folder');
  }

  function connect(): Promise<void> {
    if (kind === 'googleDrive' && !old) return google();
    const missing = missingForConnect(draft, old?.hasSecret ?? false)
      ?? (unprotected && !allowInsecure ? 'Confirm that you want to connect without protection.' : null);
    if (missing) {
      error = missing;
      return Promise.resolve();
    }
    return work(async () => connected(await placesIpc.connect(draft)));
  }

  const google = () => work(async () => {
    signingIn = true;
    try {
      await connected(await placesIpc.google(old?.id ?? null));
    } finally {
      signingIn = false;
    }
  });
  /** Another server may well encrypt. */
  function addressChanged(): void {
    cannotEncrypt = false;
    allowInsecure = false;
  }

  const accept = () => work(async () => {
    if (server) await connected(await placesIpc.trust(session, server.fingerprint));
  });
  const browse = (folder: string) => work(async () => {
    folders = await placesIpc.browse(session, folder);
    await tick();
    body?.querySelector<HTMLElement>('.folder-path')?.focus();
  });
  const createFolder = () => work(async () => {
    if (!folders || !newFolder.trim()) return;
    folders = await placesIpc.createFolder(session, folders.folder, newFolder.trim());
    newFolder = '';
  });
  const pickFolder = (location?: string) => work(async () => {
    localFolder = (await placesIpc.pickFolder('Choose the folder for the copies', location)) ?? localFolder;
  });
  const pickSource = () => work(async () => {
    source = (await placesIpc.pickFolder('Choose the folder with your documents')) ?? source;
  });
  const pickKey = () => work(async () => { keyFile = (await placesIpc.pickKey()) ?? keyFile; });

  const save = () => work(async () => {
    if (hasFolders && !source && !old) throw 'Choose the folder with your documents.';
    await placesIpc.save(session, {
      name: name.trim() || suggestName(kind, address, folderLabel),
      folder: folders?.folder ?? '',
      mode,
      sourceToken: source?.token ?? null,
      auto,
      wifiOnly: hasWifiChoice && wifiOnly,
    });
    onClose();
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (step === 'kind') void go('connect');
    else if (step === 'connect') void (server ? accept() : connect());
    else if (step === 'folder') void go('options');
    else void save();
  }
</script>

<Dialog id="place-dialog" class="dlg dlg-wide place-dialog" labelledby="place-dialog-title" {busy} dismissible={!busy} {onClose}>
  <DialogHeader id="place-dialog-title" title={old && step === 'connect' ? `Change “${old.name}”` : TITLES[step]} {onClose} closeDisabled={busy} />
  <form class="dlg-form" onsubmit={submit} autocomplete="off" novalidate>
    <div class="dlg-body dlg-fields" tabindex="-1" bind:this={body}>
      <p class="dlg-note">Step {steps.indexOf(step) + 1} of {steps.length}</p>

      {#if step === 'kind'}
        <fieldset class="template-grid place-cards">
          <legend class="visually-hidden">{TITLES.kind}</legend>
          {#each kinds as entry (entry.id)}
            <label class="template-card"><input type="radio" name="place-kind" value={entry.id} data-autofocus={entry.id === kind ? true : undefined} bind:group={kind} /><strong>{entry.label}</strong><small>{entry.hint}</small></label>
          {/each}
        </fieldset>
      {:else if step === 'connect' && server}
        <div class="place-identity" data-changed={server.previous !== null} role="alert">
          <Icon name={server.previous ? 'warning' : 'lock'} size={20} />
          <div>
            {#if server.previous}
              <strong>This is not the server you connected to before</strong>
              <p>Its {server.kind === 'certificate' ? 'certificate' : 'identity'} has changed. Someone may be pretending to be your server. Nothing was sent. Only continue if you know why it changed, for example because it was set up again or its certificate was renewed.</p>
            {:else if server.kind === 'certificate'}
              <strong>This server made its own certificate</strong>
              <p>That is common for home storage, but it means that nobody else vouches for it. Compare the fingerprint with the one your storage shows in its settings.</p>
            {:else}
              <strong>Is this your server?</strong>
              <p>You are connecting for the first time. Compare the fingerprint with the one your server shows, or ask whoever runs it.</p>
            {/if}
          </div>
        </div>
        <div class="place-fingerprint"><span>Fingerprint (SHA-256)</span><code>{server.fingerprint}</code></div>
        {#if server.previous}<div class="place-fingerprint"><span>Accepted before</span><code>{server.previous}</code></div>{/if}
      {:else if step === 'connect' && kind === 'folder'}
        <p class="dlg-text">Choose the folder for the copies. It is best to use one that is only for this.</p>
        {#if locations.length}
          <ul class="cloud-list" aria-label="Cloud folders on this computer">
            {#each locations as location (location.id)}
              <li><Icon name="folder" size={18} /><strong>{location.label}</strong><button type="button" class="secondary-button" aria-label={`Choose a folder in ${location.label}`} disabled={busy} onclick={() => pickFolder(location.id)}>Choose…</button></li>
            {/each}
          </ul>
        {/if}
        <button type="button" class="secondary-button place-pick" disabled={busy} onclick={() => pickFolder()}>{folderLabel ? 'Choose another folder…' : 'Choose a folder…'}</button>
        {#if folderLabel}<p class="place-chosen" role="status"><Icon name="folder" size={16} /><span>{folderLabel}</span></p>{/if}
      {:else if step === 'connect' && kind === 'googleDrive'}
        {#if signingIn}
          <p class="dlg-text" role="status">{hasFolders ? 'Finish signing in in your browser. Then come back here.' : 'Choose your account and allow access.'}</p>
        {:else}
          <p class="dlg-text">{old ? `You are signed in as ${old.user}.` : 'Google shows its own sign-in, so this app never sees your password.'}</p>
          <p class="dlg-note">Allow access to the files of this app. It cannot see anything else in your Drive.</p>
          {#if old}<button type="button" class="secondary-button place-pick" disabled={busy} onclick={google}>Sign in again…</button>{/if}
        {/if}
      {:else if step === 'connect' && kind === 'icloud'}
        <p class="dlg-text">This uses the iCloud account you are signed in to on this device. There is nothing to enter.</p>
        <p class="dlg-note">iCloud Drive has to be switched on in the Settings of the device, for this app too.</p>
      {:else if step === 'connect'}
        <label>Address
          <input type="text" inputmode="url" autocapitalize="none" spellcheck="false" oninput={addressChanged} bind:value={address} placeholder={kind === 'webdav' ? 'https://cloud.example.com' : 'nas.local'} />
        </label>
        <p class="dlg-note">
          {#if kind === 'webdav'}The address you open in the browser. For home storage, use the WebDAV address from its settings.
          {:else}The name or number of your server, also the one from Tailscale. Add :port only if it uses an unusual one.{/if}
        </p>
        {#if kind === 'ftp'}
          <label>Connection
            <select bind:value={protection}>
              <option value="encrypted">Encrypted (recommended)</option>
              <option value="encryptedImplicit">Encrypted, older kind (port 990)</option>
              <option value="none">Not encrypted</option>
            </select>
          </label>
        {/if}
        <label>User name {#if kind === 'smb'}<span>(empty for a guest)</span>{/if}
          <input type="text" autocapitalize="none" spellcheck="false" autocomplete="off" bind:value={user} />
        </label>
        {#if kind === 'sftp'}
          <SegmentedControl label="Sign in with" options={[{ id: 'password', label: 'Password' }, { id: 'key', label: 'Key' }]} value={signIn} onChange={(next) => { signIn = next; }} />
        {/if}
        {#if kind === 'sftp' && signIn === 'key'}
          {#if hasFolders}
            <button type="button" class="secondary-button place-pick" disabled={busy} onclick={pickKey}>Choose the key file…</button>
            {#if keyFile}<p class="place-chosen" role="status"><Icon name="file" size={16} /><span>{keyFile.label}</span></p>{/if}
          {:else}
            <label>Private key
              <textarea rows="4" autocapitalize="none" spellcheck="false" autocomplete="off" bind:value={privateKey} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"></textarea>
            </label>
          {/if}
          <label>Passphrase of the key <span>(if it has one)</span>
            <input type="password" autocomplete="off" bind:value={passphrase} />
          </label>
        {:else}
          <label>Password
            <input type="password" autocomplete="off" bind:value={password} placeholder={old?.hasSecret ? 'Saved. Leave empty to keep it.' : ''} />
          </label>
          {#if kind === 'webdav'}<p class="dlg-note">If you sign in with a second step, create an app password in the settings of your storage and use it here.</p>{/if}
        {/if}
        {#if unprotected}
          <div class="place-identity" data-changed="true">
            <Icon name="warning" size={20} />
            <div>
              <strong>This connection is not protected</strong>
              <p>{kind === 'smb' ? 'Your server cannot encrypt. Your password stays secret, but your documents travel' : 'Your password and your documents travel'} readable for anyone on the way. Only use this in your own network or through a VPN such as Tailscale, and never on public Wi-Fi.</p>
              <label class="checkbox"><input type="checkbox" bind:checked={allowInsecure} />I understand. Connect anyway.</label>
            </div>
          </div>
        {/if}
        {#if hasServer(kind)}<p class="dlg-note">Your password is kept in the password store of this device, nowhere else.</p>{/if}
      {:else if step === 'folder' && folders}
        <p class="folder-path" tabindex="-1"><Icon name="folder" size={16} /><span>{folders.folder}</span></p>
        <ul class="folder-list" aria-label="Folders">
          {#if folders.parent}
            <li><button type="button" disabled={busy} onclick={() => browse(folders!.parent!)}><Icon name="back" size={16} /><span>Up one level</span></button></li>
          {/if}
          {#each folders.names as entry (entry)}
            <li><button type="button" disabled={busy} onclick={() => browse(childFolder(folders!.folder, entry))}><Icon name="folder" size={16} /><span>{entry}</span><Icon name="chevronRight" size={14} /></button></li>
          {:else}
            <li class="folder-empty">There are no folders in here.</li>
          {/each}
        </ul>
        {#if folders.more}<p class="dlg-note">There are more folders than can be shown.</p>{/if}
        {#if canUseFolder(kind, folders.folder) || kind !== 'smb'}<div class="folder-new">
          <label>New folder in here
            <input type="text" bind:value={newFolder} placeholder="Documents" onkeydown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void createFolder(); } }} />
          </label>
          <button type="button" class="secondary-button" disabled={busy || !newFolder.trim()} onclick={createFolder}>Create</button>
        </div>{/if}
        {#if !canUseFolder(kind, folders.folder)}<p class="dlg-note">{kind === 'smb' ? 'These are the shares of your server. Open the one you want to use.' : 'Open a folder first. Only folders made by this app are shown.'}</p>{/if}
        {#if folders.hasFiles}<p class="dlg-note">There are files in this folder already. A folder that is only for this is easier to keep apart.</p>{/if}
      {:else if step === 'options'}
        <fieldset class="template-grid place-cards">
          <legend class="visually-hidden">{TITLES.options}</legend>
          {#each PLACE_MODES as entry (entry.id)}
            <label class="template-card"><input type="radio" name="place-mode" value={entry.id} bind:group={mode} /><strong>{entry.label}</strong><small>{entry.hint}</small></label>
          {/each}
        </fieldset>
        {#if hasFolders}
          <div class="place-source">
            <span>Folder with your documents</span>
            {#if source || old}<p class="place-chosen" role="status"><Icon name="folder" size={16} /><span>{source?.label ?? old?.source}</span></p>{/if}
            <button type="button" class="secondary-button place-pick" disabled={busy} onclick={pickSource}>{source || old ? 'Choose another folder…' : 'Choose a folder…'}</button>
          </div>
        {:else}
          <p class="dlg-note">This includes everything in My documents.</p>
        {/if}
        <label>Name
          <input type="text" maxlength="60" bind:value={name} />
        </label>
        <label class="checkbox"><input type="checkbox" bind:checked={auto} />{inBackground ? 'Automatically after changes, also while the app is closed' : 'Automatically, a few minutes after changes, while the app is open'}</label>
        {#if hasWifiChoice && auto}<label class="checkbox"><input type="checkbox" bind:checked={wifiOnly} />Not on mobile data</label>{/if}
        <p class="dlg-note">Included are Markdown and Slate documents and the pictures and media they use.</p>
      {/if}

      {#if error}<p class="dialog-error" role="alert">{error}</p>{/if}
    </div>
    <div class="dlg-actions">
      {#if signingIn && hasFolders}<button type="button" class="secondary-button" onclick={() => void placesIpc.googleCancel()}>Stop waiting</button>
      {:else if server || steps.indexOf(step) > 0}<button type="button" class="secondary-button" disabled={busy} onclick={back}>Back</button>
      {:else}<button type="button" class="secondary-button" disabled={busy} onclick={onClose}>Cancel</button>{/if}
      {#if server}
        <button type="submit" class={server.previous ? 'secondary-button danger-button' : 'primary-button'} disabled={busy}>{busy ? 'Connecting…' : server.previous ? 'Accept the new identity' : 'Yes, this is my server'}</button>
      {:else}
        <button type="submit" class="primary-button" disabled={busy || (step === 'folder' && !canUseFolder(kind, folders?.folder ?? '/'))}>
          {#if step === 'connect'}{signingIn ? 'Waiting for Google…' : busy ? 'Connecting…' : kind === 'googleDrive' && !old ? 'Sign in with Google' : hasServer(kind) ? 'Test connection' : 'Continue'}
          {:else if step === 'folder'}Use this folder
          {:else if step === 'options'}{busy ? 'Saving…' : 'Save and start'}
          {:else}Continue{/if}
        </button>
      {/if}
    </div>
  </form>
</Dialog>
