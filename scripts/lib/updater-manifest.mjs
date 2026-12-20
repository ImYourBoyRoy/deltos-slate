// ./scripts/lib/updater-manifest.mjs
/**
 * Pure, dependency-free verification of a Tauri updater release.
 *
 * - Structure: the release assets and `latest.json` list every expected
 *   platform bundle, signature companion, and updater URL.
 * - Cryptography: each `latest.json` platform signature is a base64 minisign
 *   signature box. It is checked against the updater public key embedded in
 *   `tauri.conf.json` with `node:crypto` Ed25519 (plus BLAKE2b-512 prehashing
 *   for the `ED` algorithm), exactly as the Tauri updater does at install time.
 *
 * Everything here is synchronous and takes plain data so it can be unit tested
 * with fixtures; scripts/verify-release-manifest.mjs adds the I/O.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';

// DER SubjectPublicKeyInfo prefix for a raw 32-byte Ed25519 public key.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const KEY_ID_LENGTH = 8;
const SIGNATURE_LENGTH = 64;
const PUBLIC_KEY_LENGTH = 32;

function base64Text(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} is empty`);
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) throw new Error(`${label} is not valid base64`);
  return Buffer.from(compact, 'base64');
}

function boxLines(text) {
  return text.split(/\r?\n/).filter((line) => line.length > 0);
}

/** Decode the base64-wrapped minisign public key stored in tauri.conf.json. */
export function decodeMinisignPublicKey(pubkeyBase64) {
  const text = base64Text(pubkeyBase64, 'updater public key').toString('utf8');
  const lines = boxLines(text);
  const keyLine = lines.find((line) => !line.startsWith('untrusted comment:'));
  if (!keyLine) throw new Error('updater public key has no key line');
  const raw = base64Text(keyLine, 'updater public key line');
  if (raw.length !== 2 + KEY_ID_LENGTH + PUBLIC_KEY_LENGTH || raw.toString('latin1', 0, 2) !== 'Ed') {
    throw new Error('updater public key is not a minisign Ed25519 key');
  }
  const publicKey = raw.subarray(2 + KEY_ID_LENGTH);
  return {
    keyId: raw.subarray(2, 2 + KEY_ID_LENGTH),
    publicKey,
    keyObject: createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey]), format: 'der', type: 'spki' }),
  };
}

/** Decode the base64-wrapped minisign signature box found in `latest.json`. */
export function decodeMinisignSignature(signatureBase64) {
  const text = base64Text(signatureBase64, 'signature').toString('utf8');
  const lines = boxLines(text);
  if (lines.length < 4 || !lines[0].startsWith('untrusted comment:') || !lines[2].startsWith('trusted comment:')) {
    throw new Error('signature is not a minisign signature box');
  }
  const raw = base64Text(lines[1], 'signature line');
  if (raw.length !== 2 + KEY_ID_LENGTH + SIGNATURE_LENGTH) throw new Error('signature has an unexpected length');
  const algorithm = raw.toString('latin1', 0, 2);
  if (algorithm !== 'Ed' && algorithm !== 'ED') throw new Error(`unsupported minisign algorithm: ${algorithm}`);
  const globalSignature = base64Text(lines[3], 'global signature');
  if (globalSignature.length !== SIGNATURE_LENGTH) throw new Error('global signature has an unexpected length');
  return {
    algorithm,
    keyId: raw.subarray(2, 2 + KEY_ID_LENGTH),
    signature: raw.subarray(2 + KEY_ID_LENGTH),
    trustedComment: lines[2].slice('trusted comment:'.length).replace(/^ /, ''),
    globalSignature,
  };
}

/** SHA-style digest of a file, streamed (BLAKE2b-512 is minisign's prehash). */
export function blake2b512File(path) {
  return new Promise((resolveDigest, reject) => {
    const hash = createHash('blake2b512');
    createReadStream(path).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolveDigest(hash.digest()));
  });
}

/**
 * Verify a decoded signature for a message. For the prehashed `ED` algorithm
 * pass the BLAKE2b-512 digest of the file as `message`; for legacy `Ed` pass
 * the file bytes. Returns a list of failures (empty means valid).
 */
export function verifyDecodedSignature(publicKey, signature, message) {
  const failures = [];
  if (!publicKey.keyId.equals(signature.keyId)) failures.push('signature key ID does not match the updater public key');
  if (!verify(null, message, publicKey.keyObject, signature.signature)) failures.push('signature does not verify against the updater public key');
  const globalMessage = Buffer.concat([signature.signature, Buffer.from(signature.trustedComment, 'utf8')]);
  if (!verify(null, globalMessage, publicKey.keyObject, signature.globalSignature)) failures.push('trusted-comment signature does not verify');
  return failures;
}

/** Verify an artifact file on disk against its `latest.json` signature. */
export async function verifyArtifactFile(publicKey, signatureBase64, path) {
  const signature = decodeMinisignSignature(signatureBase64);
  const message = signature.algorithm === 'ED' ? await blake2b512File(path) : await readFile(path);
  return verifyDecodedSignature(publicKey, signature, message);
}

/** Cheap check usable before artifacts are downloaded: format and key ID. */
export function checkSignatureFormat(publicKey, signatureBase64) {
  try {
    const signature = decodeMinisignSignature(signatureBase64);
    return publicKey.keyId.equals(signature.keyId) ? [] : ['signature key ID does not match the updater public key'];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

/** Release asset names that must exist for a version (mirrors the release matrix). */
export function expectedReleaseAssets(version) {
  const prefix = `Markdown-Desktop-${version}`;
  return {
    windowsSetup: `${prefix}-Windows-x64-setup.exe`,
    windowsMsi: `${prefix}-Windows-x64.msi`,
    windowsPortable: `${prefix}-Windows-x64-Portable.exe`,
    windowsArmSetup: `${prefix}-Windows-ARM64-setup.exe`,
    windowsArmMsi: `${prefix}-Windows-ARM64.msi`,
    windowsArmPortable: `${prefix}-Windows-ARM64-Portable.exe`,
    macAppleDmg: `${prefix}-macOS-Apple-Silicon.dmg`,
    macIntelDmg: `${prefix}-macOS-Intel.dmg`,
    macAppleArchive: `${prefix}-macOS-Apple-Silicon.app.tar.gz`,
    macIntelArchive: `${prefix}-macOS-Intel.app.tar.gz`,
    linuxAppImage: `${prefix}-Linux-x64.AppImage`,
    linuxDeb: `${prefix}-Linux-x64.deb`,
    linuxRpm: `${prefix}-Linux-x64.rpm`,
    linuxArmAppImage: `${prefix}-Linux-ARM64.AppImage`,
    linuxArmDeb: `${prefix}-Linux-ARM64.deb`,
    linuxArmRpm: `${prefix}-Linux-ARM64.rpm`,
  };
}

/** Updater platform key -> expected release asset name. */
export function expectedUpdaterAssets(expected) {
  return {
    'windows-x86_64': expected.windowsSetup,
    'windows-aarch64': expected.windowsArmSetup,
    'darwin-aarch64': expected.macAppleArchive,
    'darwin-x86_64': expected.macIntelArchive,
    'linux-x86_64': expected.linuxAppImage,
    'linux-aarch64': expected.linuxArmAppImage,
  };
}

/**
 * Build a resolver mapping an updater URL (browser download URL or GitHub API
 * asset URL) to `{ asset, name, kind }` using the release's asset list.
 */
export function createAssetResolver(assets, repository) {
  const assetsByName = new Map(assets.map((asset) => [asset.name, asset]));
  const assetsByApiUrl = new Map(assets.map((asset) => [asset.apiUrl, asset]));
  const expectedDownloadBase = `https://github.com/${repository}/releases/download/`;
  const expectedApiAssetBase = `https://api.github.com/repos/${repository}/releases/assets/`;
  return (url) => {
    try {
      const parsed = new URL(url);
      const normalizedUrl = `${parsed.origin}${parsed.pathname}`;
      if (normalizedUrl.startsWith(expectedApiAssetBase)) {
        const asset = assetsByApiUrl.get(normalizedUrl);
        return { asset, name: asset?.name ?? '', kind: 'api' };
      }
      if (normalizedUrl.startsWith(expectedDownloadBase)) {
        const name = decodeURIComponent(parsed.pathname.split('/').pop() ?? '');
        return { asset: assetsByName.get(name), name, kind: 'browser' };
      }
    } catch {
      // Reported by the caller as an unsupported updater URL.
    }
    return { asset: undefined, name: '', kind: 'unsupported' };
  };
}

/**
 * Structural verification of a release plus its updater manifest.
 *
 * @param {object} input
 * @param {{ assets?: {name: string, apiUrl?: string, state?: string}[] }} input.release `gh release view --json assets` output
 * @param {any} input.latest parsed latest.json (untrusted shape; validated below)
 * @param {string} input.version version without a leading `v`
 * @param {string} input.repository `owner/name`
 * @returns {{ failures: string[], updaterPlatforms: Record<string, string>, assetNames: string[] }}
 */
export function verifyManifestStructure({ release, latest, version, repository }) {
  const assets = release.assets ?? [];
  const names = assets.map((asset) => asset.name);
  const assetsByName = new Map(assets.map((asset) => [asset.name, asset]));
  const expected = expectedReleaseAssets(version);
  const failures = [];

  for (const [label, name] of Object.entries(expected)) {
    if (!names.includes(name)) failures.push(`${label} is missing: ${name}`);
  }
  for (const name of [expected.windowsSetup, expected.windowsMsi, expected.windowsArmSetup, expected.windowsArmMsi, expected.macAppleArchive, expected.macIntelArchive, expected.linuxAppImage, expected.linuxDeb, expected.linuxRpm, expected.linuxArmAppImage, expected.linuxArmDeb, expected.linuxArmRpm]) {
    if (!names.includes(`${name}.sig`)) failures.push(`signed companion is missing: ${name}.sig`);
  }
  if (!names.includes('latest.json')) failures.push('latest.json updater metadata is missing');
  if (String(latest.version ?? '').replace(/^v/, '') !== version) failures.push(`latest.json version does not match release: ${latest.version ?? 'missing'}`);

  const resolveReleaseAsset = createAssetResolver(assets, repository);

  const updaterPlatforms = Object.entries(latest.platforms ?? {});
  if (updaterPlatforms.length === 0) failures.push('latest.json contains no updater platforms');
  for (const [platform, data] of updaterPlatforms) {
    if (!data?.signature || !data?.url) {
      failures.push(`latest.json platform is incomplete: ${platform}`);
      continue;
    }
    const resolved = resolveReleaseAsset(data.url);
    if (!resolved.asset) {
      failures.push(`latest.json URL does not point to an uploaded release asset: ${platform} -> ${resolved.name || data.url}`);
      continue;
    }
    if (resolved.asset.state && resolved.asset.state !== 'uploaded') failures.push(`latest.json asset is not uploaded: ${platform} -> ${resolved.name} (${resolved.asset.state})`);
    if (!assetsByName.has(`${resolved.name}.sig`)) failures.push(`latest.json asset has no signed companion: ${resolved.name}.sig`);
  }
  for (const [platform, expectedAsset] of Object.entries(expectedUpdaterAssets(expected))) {
    const data = latest.platforms?.[platform];
    if (!data) {
      failures.push(`latest.json is missing required updater platform: ${platform}`);
      continue;
    }
    if (!data.url) {
      failures.push(`latest.json required updater platform has no URL: ${platform}`);
      continue;
    }
    const resolved = resolveReleaseAsset(data.url);
    if (resolved.name !== expectedAsset) failures.push(`latest.json platform points to the wrong asset: ${platform} -> ${resolved.name || data.url}; expected ${expectedAsset}`);
  }

  return {
    failures,
    assetNames: names,
    updaterPlatforms: Object.fromEntries(updaterPlatforms.map(([platform, data]) => [platform, data?.url])),
  };
}

/** Platforms whose manifest differs between two parsed latest.json documents. */
export function manifestDifferences(left, right) {
  const failures = [];
  if (String(left.version) !== String(right.version)) failures.push(`version differs: ${left.version} vs ${right.version}`);
  const platforms = new Set([...Object.keys(left.platforms ?? {}), ...Object.keys(right.platforms ?? {})]);
  for (const platform of platforms) {
    const a = left.platforms?.[platform];
    const b = right.platforms?.[platform];
    if (!a || !b) failures.push(`platform present in only one manifest: ${platform}`);
    else if (a.url !== b.url || a.signature !== b.signature) failures.push(`platform differs between manifests: ${platform}`);
  }
  return failures;
}
