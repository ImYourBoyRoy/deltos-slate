import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkSignatureFormat,
  decodeMinisignPublicKey,
  decodeMinisignSignature,
  expectedReleaseAssets,
  expectedUpdaterAssets,
  manifestDifferences,
  verifyArtifactFile,
  verifyManifestStructure,
} from './updater-manifest.mjs';

const b64 = (value) => Buffer.from(value).toString('base64');

function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyId = randomBytes(8);
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const pubkey = b64(`untrusted comment: minisign public key: TEST\n${b64(Buffer.concat([Buffer.from('Ed'), keyId, raw]))}\n`);
  return { privateKey, keyId, pubkey };
}

/** Build a base64 minisign signature box like `tauri signer sign` does. */
function signArtifact(key, bytes, algorithm = 'ED', trusted = 'timestamp:1 file:test') {
  const message = algorithm === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
  const signature = sign(null, message, key.privateKey);
  const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), key.privateKey);
  const line = b64(Buffer.concat([Buffer.from(algorithm), key.keyId, signature]));
  return b64(`untrusted comment: signature from tauri secret key\n${line}\ntrusted comment: ${trusted}\n${b64(global)}\n`);
}

function withArtifact(bytes, run) {
  const directory = mkdtempSync(join(tmpdir(), 'updater-manifest-'));
  const file = join(directory, 'artifact.bin');
  writeFileSync(file, bytes);
  return Promise.resolve(run(file)).finally(() => rmSync(directory, { recursive: true, force: true }));
}

test('the repository updater public key decodes as a minisign Ed25519 key', () => {
  const config = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const key = decodeMinisignPublicKey(config.plugins.updater.pubkey);
  assert.equal(key.keyId.length, 8);
  assert.equal(key.publicKey.length, 32);
});

test('prehashed (ED) and legacy (Ed) signatures verify; tampering and wrong keys fail', async () => {
  const key = makeKey();
  const publicKey = decodeMinisignPublicKey(key.pubkey);
  const bytes = randomBytes(4096);
  for (const algorithm of ['ED', 'Ed']) {
    const signature = signArtifact(key, bytes, algorithm);
    assert.equal(decodeMinisignSignature(signature).algorithm, algorithm);
    assert.deepEqual(checkSignatureFormat(publicKey, signature), []);
    await withArtifact(bytes, async (file) => assert.deepEqual(await verifyArtifactFile(publicKey, signature, file), []));
    await withArtifact(Buffer.concat([bytes, Buffer.from('x')]), async (file) => {
      assert.match((await verifyArtifactFile(publicKey, signature, file)).join('\n'), /does not verify/);
    });
  }
  const other = decodeMinisignPublicKey(makeKey().pubkey);
  const signature = signArtifact(key, bytes);
  assert.match(checkSignatureFormat(other, signature).join('\n'), /key ID/);
  await withArtifact(bytes, async (file) => assert.notDeepEqual(await verifyArtifactFile(other, signature, file), []));
});

test('a forged trusted comment is rejected', async () => {
  const key = makeKey();
  const publicKey = decodeMinisignPublicKey(key.pubkey);
  const bytes = randomBytes(64);
  const original = Buffer.from(signArtifact(key, bytes, 'ED', 'timestamp:1'), 'base64').toString('utf8');
  const forged = b64(original.replace('timestamp:1', 'timestamp:2'));
  await withArtifact(bytes, async (file) => {
    assert.match((await verifyArtifactFile(publicKey, forged, file)).join('\n'), /trusted-comment/);
  });
});

test('malformed keys and signatures are reported, not thrown past the format check', () => {
  const publicKey = decodeMinisignPublicKey(makeKey().pubkey);
  assert.throws(() => decodeMinisignPublicKey(''), /empty/);
  assert.throws(() => decodeMinisignPublicKey('not base64!!'), /base64/);
  for (const bad of ['', 'not base64!!', b64('untrusted comment: x\nAAAA\n')]) {
    assert.equal(checkSignatureFormat(publicKey, bad).length, 1);
  }
});

/** @param {(context: any) => void} [mutate] */
function fixtureRelease(version, repository, mutate = () => {}) {
  const expected = expectedReleaseAssets(version);
  const names = [...Object.values(expected), 'latest.json'];
  for (const name of Object.values(expected)) if (!/Portable|dmg/.test(name)) names.push(`${name}.sig`);
  const assets = names.map((name, index) => ({ name, state: 'uploaded', apiUrl: `https://api.github.com/repos/${repository}/releases/assets/${1000 + index}` }));
  const latest = {
    version,
    platforms: Object.fromEntries(Object.entries(expectedUpdaterAssets(expected)).map(([platform, name]) => [platform, {
      signature: 'sig',
      url: `https://github.com/${repository}/releases/download/v${version}/${name}`,
    }])),
  };
  const release = { assets };
  mutate({ release, latest, expected });
  return { release, latest, version, repository };
}

test('a complete release and manifest pass the structural check', () => {
  const { failures, updaterPlatforms } = verifyManifestStructure(fixtureRelease('1.2.3', 'o/r'));
  assert.deepEqual(failures, []);
  assert.equal(Object.keys(updaterPlatforms).length, 6);
});

test('API-style updater URLs resolve through the asset list', () => {
  const input = fixtureRelease('1.2.3', 'o/r', ({ release, latest, expected }) => {
    const asset = release.assets.find((candidate) => candidate.name === expected.windowsSetup);
    latest.platforms['windows-x86_64'].url = asset.apiUrl;
  });
  assert.deepEqual(verifyManifestStructure(input).failures, []);
});

test('structural failures are specific', () => {
  /** @type {Array<[(context: any) => void, RegExp]>} */
  const cases = [
    [({ release, expected }) => { release.assets = release.assets.filter((asset) => asset.name !== expected.linuxArmAppImage); }, /linuxArmAppImage is missing/],
    [({ release, expected }) => { release.assets = release.assets.filter((asset) => asset.name !== `${expected.windowsSetup}.sig`); }, /signed companion is missing/],
    [({ latest }) => { latest.version = '9.9.9'; }, /version does not match/],
    [({ latest }) => { delete latest.platforms['darwin-aarch64']; }, /missing required updater platform: darwin-aarch64/],
    [({ latest }) => { latest.platforms['linux-x86_64'].signature = ''; }, /platform is incomplete: linux-x86_64/],
    [({ latest, expected }) => { latest.platforms['windows-aarch64'].url = latest.platforms['windows-aarch64'].url.replace(expected.windowsArmSetup, expected.windowsArmMsi); }, /wrong asset: windows-aarch64/],
    [({ latest }) => { latest.platforms['darwin-x86_64'].url = 'https://evil.example/app.tar.gz'; }, /does not point to an uploaded release asset: darwin-x86_64/],
    [({ release, expected }) => { release.assets.find((asset) => asset.name === expected.windowsSetup).state = 'starter'; }, /is not uploaded/],
    [({ latest }) => { latest.platforms = {}; }, /no updater platforms/],
  ];
  for (const [mutate, pattern] of cases) {
    const { failures } = verifyManifestStructure(fixtureRelease('1.2.3', 'o/r', mutate));
    assert.match(failures.join('\n'), pattern);
  }
});

test('manifest comparison flags version, url, signature, and platform drift', () => {
  const base = { version: '1.0.0', platforms: { a: { url: 'u', signature: 's' }, b: { url: 'u2', signature: 's2' } } };
  assert.deepEqual(manifestDifferences(base, structuredClone(base)), []);
  const drifted = structuredClone(base);
  drifted.version = '1.0.1';
  drifted.platforms.a.signature = 'x';
  delete drifted.platforms.b;
  const messages = manifestDifferences(base, drifted).join('\n');
  assert.match(messages, /version differs/);
  assert.match(messages, /platform differs between manifests: a/);
  assert.match(messages, /only one manifest: b/);
});
