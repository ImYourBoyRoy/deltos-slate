<script lang="ts">
  import { useAppSettings } from '../lib/app-settings.svelte';
  import { library } from '../lib/library.svelte';
  import type { CompatibilityTarget, MarkdownProfile } from '../lib/types';
  import type { OpenDocumentsIn } from '../lib/layout-policy';
  import type { StartupViewPreference } from '../lib/view-mode';
  import Dialog from './Dialog.svelte';
  import Icon from './Icon.svelte';
  import { launchAnimationOn, setLaunchAnimation } from '../lib/launch';
  import { SCREEN_ROTATIONS, screenRotation, type ScreenRotation } from '../lib/screen-rotation.svelte';
  import PlacesPanel from './PlacesPanel.svelte';
  import ReadingSettings from './ReadingSettings.svelte';
  import ThemePicker from './ThemePicker.svelte';

  interface Props {
    hasActiveDocument: boolean;
    consolidatingAssets: boolean;
    onClose: () => void;
    /** Changing the target re-checks every open tab, so the shell owns it. */
    onCompatibilityTargetChange: (target: CompatibilityTarget) => void;
    /** Changing the depth rescans the workspace, so the shell owns it. */
    onScanDepthChange: (depth: number) => void;
    /** Disabling remote media must also dismiss an open remote preview. */
    onRemoteImagesChange: (enabled: boolean) => void;
    onConsolidate: () => void;
    onMakeDefault: () => void;
  }

  let {
    hasActiveDocument,
    consolidatingAssets,
    onClose,
    onCompatibilityTargetChange,
    onScanDepthChange,
    onRemoteImagesChange,
    onConsolidate,
    onMakeDefault,
  }: Props = $props();

  // Preferences live in the shared store and persist from their own setters.
  const settings = useAppSettings();
  let launch = $state(launchAnimationOn());
</script>

<Dialog id="settings-dialog" class="settings-modal" label="Settings" {onClose}>
  <div class="settings-header"><h2>Settings</h2><button id="settings-close" class="icon-button" type="button" aria-label="Close settings" data-autofocus onclick={onClose}><Icon name="close" size={16} /></button></div>
  <div class="settings-section settings-appearance"><h3 id="theme-heading">Theme</h3><p>Choose how the app looks. System follows your device’s light or dark setting.</p><ThemePicker /></div>
  <div class="settings-section settings-reading"><h3 id="reading-heading">Reading</h3><p>How documents look when you read and write. Changes apply to every open document.</p><ReadingSettings /></div>
  <PlacesPanel />
  <div class="settings-grid">
    <label for="launch-animation-setting">Opening animation<select id="launch-animation-setting" value={launch ? 'on' : 'off'} onchange={(event) => { launch = event.currentTarget.value === 'on'; setLaunchAnimation(launch); }}><option value="on">On</option><option value="off">Off</option></select><small>Plays while the app gets ready; a tap or key skips it. It stays off when your device asks for less motion.</small></label>
    {#if screenRotation.available}<label for="screen-rotation-setting">Screen rotation<select id="screen-rotation-setting" value={screenRotation.mode} onchange={(event) => void screenRotation.set(event.currentTarget.value as ScreenRotation)}>{#each SCREEN_ROTATIONS as { id, label } (id)}<option value={id}>{label}</option>{/each}</select><small>Auto turns with the phone. Portrait and Landscape keep the app that way.</small></label>{/if}
    <label for="open-in-setting">Open documents in<select id="open-in-setting" value={settings.openIn} onchange={(event) => settings.setOpenIn(event.currentTarget.value as OpenDocumentsIn)}><option value="reading">Reading view</option><option value="editing">Editing view</option></select></label>
    <label for="new-document-setting">Save new documents as<select id="new-document-setting" value={settings.newDocumentType} onchange={(event) => settings.setNewDocumentType(event.currentTarget.value as 'slate' | 'md')}><option value="slate">Slate (.slate)</option><option value="md">Markdown (.md)</option></select><small>Slate keeps the text and its images in one file. Markdown is plain text for Git, GitHub and other editors. You can choose each time you save.</small></label>
    <label for="startup-view-setting">Startup view<select id="startup-view-setting" value={settings.startupView} onchange={(event) => settings.setStartupView(event.currentTarget.value as StartupViewPreference)}><option value="remember">Remember last used</option><option value="rendered">Always Rendered</option><option value="source">Always Raw</option><option value="split">Always Split</option></select><small>Used when Deltos Slate launches. You can still switch views any time during a session.</small></label>
    <label for="profile-setting">Editor profile<select id="profile-setting" value={settings.profile} onchange={(event) => settings.setProfile(event.currentTarget.value as MarkdownProfile)}><option value="github">GitHub</option><option value="extended">Extended</option><option value="commonmarkStrict">CommonMark Strict</option></select><small>Controls local parsing, preview, and the current authoring affordances.</small></label>
    <label for="compatibility-target-setting">Check against<select id="compatibility-target-setting" value={settings.compatibilityTarget} onchange={(event) => onCompatibilityTargetChange(event.currentTarget.value as CompatibilityTarget)}><option value="githubReadme">GitHub README (advisory)</option><option value="none">None</option></select><small>Advisory only. It does not change rendering, editing, or saving.</small></label>
    <label for="spellcheck-setting">Spell check<select id="spellcheck-setting" value={settings.spellcheck ? 'enabled' : 'disabled'} onchange={(event) => settings.setSpellcheck(event.currentTarget.value === 'enabled')}><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select><small>Uses the platform WebView dictionary for editable text. Turn it off for sensitive text or when the operating system dictionary is unavailable.</small></label>
    <label for="autosave-setting">Save automatically<select id="autosave-setting" value={settings.autosave ? 'enabled' : 'disabled'} onchange={(event) => settings.setAutosave(event.currentTarget.value === 'enabled')}><option value="enabled">On</option><option value="disabled">Off</option></select><small>Saves a moment after you stop typing. Earlier versions are kept for 30 days, so you can always go back.</small></label>
    <label for="reader-keys-setting">Reader keyboard shortcuts<select id="reader-keys-setting" value={settings.readerKeys ? 'enabled' : 'disabled'} onchange={(event) => settings.setReaderKeys(event.currentTarget.value === 'enabled')}><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select><small>Single keys in the reading view: Space and Shift+Space to page, J and K to scroll, [ and ] for headings, / to find, O for the outline. They never act while you type. Press ? in the reader for the full list.</small></label>
    <label for="reopen-workspace-setting">Reopen last folder on launch<select id="reopen-workspace-setting" value={library.reopenWorkspace ? 'enabled' : 'disabled'} onchange={(event) => library.setReopenWorkspace(event.currentTarget.value === 'enabled')}><option value="enabled">Enabled</option><option value="disabled">Disabled</option></select><small>When Deltos Slate starts without a file to open, it brings back the folder you were last in. If that folder is gone, you see the home screen.</small></label>
    <label for="remote-media-setting">Remote media<select id="remote-media-setting" value={settings.remoteImages ? 'enabled' : 'disabled'} onchange={(event) => onRemoteImagesChange(event.currentTarget.value === 'enabled')}><option value="enabled">Enabled with safe fetch policy</option><option value="disabled">Disabled</option></select><small>Controls remote images, direct video files, and provider embeds. Nothing is fetched until the rendered item is near the viewport.</small></label>
    <label for="scan-depth-setting">Folder scan depth<input id="scan-depth-setting" type="number" min="1" max="12" value={settings.scanDepth} oninput={(event) => onScanDepthChange(Number(event.currentTarget.value))} /></label>
    <label for="asset-folder-setting">Default asset folder<input id="asset-folder-setting" value={settings.assetFolder} oninput={(event) => settings.setAssetFolder(event.currentTarget.value)} /><small>Document-relative, for example <code>assets</code> or <code>docs/media</code>. Images are copied or linked into this folder when you add them from the desktop app.</small></label>
  </div>
  <div class="settings-section"><h3>Assets</h3><p>Consolidate resolvable local image references into the document-relative asset folder. Files are copied, never moved or deleted; missing and skipped references are reported in the status bar.</p><button type="button" class="secondary-button" disabled={!hasActiveDocument || consolidatingAssets} onclick={onConsolidate}>{consolidatingAssets ? 'Consolidating…' : 'Consolidate referenced images'}</button></div>
  <div class="settings-section settings-desktop-only"><h3>Integration</h3><p>The installer registers Deltos Slate for .slate, .textpack, .md, .markdown, .mdown, and .mkdown. Defaults change only after you approve — on Windows in Settings, on macOS and Linux after you confirm here.</p><button type="button" class="secondary-button" onclick={onMakeDefault}>Make Default Markdown App…</button></div>
  <div class="settings-section"><h3>Privacy &amp; security</h3><p>Markdown is parsed and sanitized in the Rust core. No document content is loaded as an internal web page and no generic filesystem or shell capability is exposed to the UI.</p></div>
</Dialog>
