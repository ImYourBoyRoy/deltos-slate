#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (relativePath) => readFileSync(join(projectRoot, relativePath), 'utf8');
const parseJson = (relativePath) => JSON.parse(read(relativePath));
const failures = [];

const packageJson = parseJson('package.json');
const cargoToml = read('src-tauri/Cargo.toml');
const tauriConfig = parseJson('src-tauri/tauri.conf.json');
const releaseConfig = parseJson('src-tauri/tauri.release.conf.json');
const capability = parseJson('src-tauri/capabilities/default.json');
const releaseWorkflow = read('.github/workflows/release.yml');

for (const dependency of ['@tauri-apps/plugin-process', '@tauri-apps/plugin-updater']) {
  if (!packageJson.dependencies?.[dependency]) failures.push(`missing frontend updater dependency: ${dependency}`);
}
for (const dependency of ['tauri-plugin-process', 'tauri-plugin-updater']) {
  if (!new RegExp(`^${dependency.replaceAll('-', '\\-')}\\s*=`, 'm').test(cargoToml)) {
    failures.push(`missing Rust updater dependency: ${dependency}`);
  }
}

const updater = tauriConfig.plugins?.updater;
if (!updater || typeof updater.pubkey !== 'string' || updater.pubkey.length < 80) {
  failures.push('Tauri updater public key is missing or still a placeholder');
}
if (!Array.isArray(updater?.endpoints) || updater.endpoints.length !== 1 || !updater.endpoints[0].startsWith('https://')) {
  failures.push('Tauri updater must have exactly one HTTPS endpoint');
}
if (tauriConfig.bundle?.createUpdaterArtifacts !== false) failures.push('base Tauri config must not require signing secrets');
if (releaseConfig.bundle?.createUpdaterArtifacts !== true) failures.push('release Tauri config must enable updater artifacts');

// A capability entry is either an identifier string or a scoped object
// ({ identifier, allow, deny }); accept both so URL scoping can be tightened
// without changing this audit.
const permissionIds = (capability.permissions ?? []).map((entry) => (typeof entry === 'string' ? entry : entry?.identifier));
for (const permission of ['process:allow-restart', 'updater:default']) {
  if (!permissionIds.includes(permission)) failures.push(`missing updater capability permission: ${permission}`);
}
for (const forbidden of ['process:default', 'opener:default', 'opener:allow-reveal-item-in-dir']) {
  if (permissionIds.includes(forbidden)) failures.push(`capability is broader than required: ${forbidden}`);
}
if (!permissionIds.includes('opener:allow-open-url')) {
  failures.push('missing narrowly scoped opener permission: opener:allow-open-url');
}
for (const marker of ['TAURI_SIGNING_PRIVATE_KEY', 'uploadUpdaterJson: true', 'releaseAssetNamePattern:', 'updaterJsonPreferNsis: true', 'tauri.release.conf.json', 'gh release upload']) {
  if (!releaseWorkflow.includes(marker)) failures.push(`release workflow is missing updater marker: ${marker}`);
}
const prePublishVerification = releaseWorkflow.indexOf('name: Verify release assets before publication');
const publishRelease = releaseWorkflow.indexOf('name: Publish release');
if (prePublishVerification < 0 || publishRelease < 0 || prePublishVerification > publishRelease) {
  failures.push('release assets must be verified before publication');
}
if (!releaseWorkflow.includes('releaseTag = if') || !releaseWorkflow.includes('!inputs.verify_only')) {
  failures.push('manual release dispatch and verify-only behavior must use the versioned tag safely');
}
for (const marker of ['windows-11-vs2026-arm', 'ubuntu-22.04-arm', 'aarch64-pc-windows-msvc', 'aarch64-unknown-linux-gnu', 'Windows-ARM64', 'Linux-ARM64']) {
  if (!releaseWorkflow.includes(marker)) failures.push(`release workflow is missing ARM updater marker: ${marker}`);
}
// The updater platform keys are verified by scripts/lib/updater-manifest.mjs.
const manifestVerifier = read('scripts/lib/updater-manifest.mjs');
for (const marker of ['windows-x86_64', 'windows-aarch64', 'darwin-x86_64', 'darwin-aarch64', 'linux-x86_64', 'linux-aarch64']) {
  if (!manifestVerifier.includes(marker)) failures.push(`updater manifest verifier is missing platform: ${marker}`);
}
if (!releaseWorkflow.includes('scripts/verify-release-manifest.mjs')) failures.push('release workflow must verify the updater manifest with scripts/verify-release-manifest.mjs');
for (const obsoleteMarker of ['includeUpdaterJson:', 'assetNamePattern:']) {
  if (releaseWorkflow.includes(obsoleteMarker)) failures.push(`release workflow still uses obsolete Tauri Action v0 input: ${obsoleteMarker}`);
}
if (!/max-parallel:\s*1/.test(releaseWorkflow)) {
  failures.push('release workflow must serialize shared draft-release/latest.json uploads');
}

// The workflows are not parsed with a YAML library (none is a project
// dependency); these helpers read the fixed two-space GitHub Actions layout.
function topLevelBlock(source, key) {
  const match = new RegExp(`^${key}:\\s*\\n((?:[ \\t].*\\n|\\n)*)`, 'm').exec(source);
  return match?.[1] ?? '';
}
function jobBlock(source, jobName) {
  const jobs = topLevelBlock(source, 'jobs');
  const match = new RegExp(`^  ${jobName}:\\s*\\n((?:    .*\\n|\\n)*)`, 'm').exec(jobs);
  return match?.[1] ?? '';
}
const workflowPermissions = topLevelBlock(releaseWorkflow, 'permissions');
if (!/^ {2}contents:\s*read\s*$/m.test(workflowPermissions) || /write/.test(workflowPermissions)) {
  failures.push('release workflow must default to read-only permissions (contents: read); grant write per job');
}
if (!/^ {6}contents:\s*write\s*$/m.test(jobBlock(releaseWorkflow, 'release'))) {
  failures.push('release build job must request contents: write for draft-release uploads');
}
const publishJob = jobBlock(releaseWorkflow, 'publish');
for (const grant of ['contents: write', 'id-token: write', 'attestations: write']) {
  if (!publishJob.includes(`      ${grant}`)) failures.push(`release publish job is missing permission: ${grant}`);
}
if (/id-token:|attestations:/.test(workflowPermissions) || /id-token:|attestations:/.test(jobBlock(releaseWorkflow, 'release'))) {
  failures.push('attestation permissions must be granted to the publish job only');
}
if (!/^concurrency:/m.test(releaseWorkflow) || !/cancel-in-progress:\s*false/.test(topLevelBlock(releaseWorkflow, 'concurrency'))) {
  failures.push('release workflow must use a concurrency group that never cancels an in-progress release');
}
for (const job of ['release', 'publish']) {
  if (!/^ {4}timeout-minutes:\s*\d+/m.test(jobBlock(releaseWorkflow, job))) failures.push(`release job ${job} must set timeout-minutes`);
}
// Post-publication verification must fetch the published latest.json and
// verify its signatures, after the publish step.
const publishStep = releaseWorkflow.indexOf('name: Publish release');
const postVerification = releaseWorkflow.indexOf('name: Verify published updater manifest and signatures');
if (postVerification < publishStep || !/--published/.test(releaseWorkflow) || !/--download-dir/.test(releaseWorkflow)) {
  failures.push('release workflow must verify the published latest.json and updater signatures after publication');
}
if (/\$\{\{\s*github\.ref_name\s*\}\}/.test(releaseWorkflow.replace(/^\s*[A-Z_]+:\s*\$\{\{ github\.ref_name \}\}\s*$/gm, ''))) {
  failures.push('release workflow must pass github.ref_name through env, not interpolate it into scripts');
}
if (!releaseWorkflow.includes('Release tag must match package.json version')) {
  failures.push('release workflow must reject tags that do not match package.json version');
}

if (read('src-tauri/src/lib.rs').includes('check_for_updates') || read('src/lib/ipc.ts').includes('check_for_updates')) {
  failures.push('legacy unauthenticated custom update command remains wired');
}
if (!read('src-tauri/src/lib.rs').includes('check-for-updates')) {
  failures.push('Help menu must expose check-for-updates');
}
if (!read('src/lib/updater.ts').includes('checkForAppUpdate') || !read('src/lib/updater.ts').includes('installAppUpdate')) {
  failures.push('frontend updater module must expose checkForAppUpdate and installAppUpdate');
}
if (/api\.github\.com\/repos\/.*\/releases\/latest/.test(read('src/App.svelte')) || /api\.github\.com\/repos\/.*\/releases\/latest/.test(read('src/lib/updater.ts'))) {
  failures.push('webview must not fetch GitHub Releases directly; use the signed Tauri updater');
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}

console.log('Updater configuration audit passed: signed Tauri updater is configured for release-only artifact generation.');
