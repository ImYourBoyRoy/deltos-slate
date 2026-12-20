#!/usr/bin/env node
// ./scripts/verify-release-manifest.mjs
/**
 * Verify a Tauri updater release before and after publication.
 *
 *   node scripts/verify-release-manifest.mjs \
 *     --release-json release.json --manifest release-assets/latest.json \
 *     --repo owner/name --tag v1.2.3
 *
 *   node scripts/verify-release-manifest.mjs --published \
 *     --release-json release-published.json --compare release-assets/latest.json \
 *     --download-dir "$RUNNER_TEMP/updater-artifacts" --repo owner/name --tag v1.2.3
 *
 * Always: release/`latest.json` structure (see lib/updater-manifest.mjs) and
 * the format and key ID of every platform signature against the public key in
 * tauri.conf.json. With `--published` the manifest is fetched from the live
 * `releases/latest/download/latest.json` URL (with retries for CDN lag).
 * With `--download-dir` every updater artifact is downloaded (from its published
 * URL, or through the authenticated API asset URL while the release is still a
 * draft, so `GH_TOKEN` is required for drafts) and its minisign signature is
 * verified cryptographically (files are named after their release assets). With
 * `--published` or `--check-urls` and no download directory each URL is only
 * checked for reachability; without any of these flags no artifact is fetched.
 * `--compare` requires the manifest to equal a previously verified one (the
 * draft's latest.json).
 *
 * Exit 0 when everything passes, 1 otherwise.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  checkSignatureFormat,
  createAssetResolver,
  decodeMinisignPublicKey,
  manifestDifferences,
  verifyArtifactFile,
  verifyManifestStructure,
} from './lib/updater-manifest.mjs';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const USER_AGENT = 'markdown-desktop-release-verifier';

/** GitHub API asset URLs need an octet-stream Accept header; a token (if any) only raises rate limits. */
function requestHeaders(url) {
  const headers = { 'user-agent': USER_AGENT };
  if (new URL(url).hostname === 'api.github.com') {
    headers.accept = 'application/octet-stream';
    if (process.env.GH_TOKEN) headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
  }
  return headers;
}

/**
 * @param {string} url
 * @param {{ attempts: number, delayMs: number, method?: string, accept?: string }} options
 */
async function fetchWithRetry(url, { attempts, delayMs, method = 'GET', accept }) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { method, redirect: 'follow', headers: { ...requestHeaders(url), ...(accept ? { accept } : {}) } });
      if (response.ok) return response;
      lastError = new Error(`${method} ${url} -> HTTP ${response.status}`);
      await response.body?.cancel();
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await new Promise((done) => setTimeout(done, delayMs));
  }
  throw lastError;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'release-json': { type: 'string' },
      manifest: { type: 'string' },
      url: { type: 'string' },
      published: { type: 'boolean', default: false },
      'check-urls': { type: 'boolean', default: false },
      compare: { type: 'string' },
      repo: { type: 'string', default: process.env.GITHUB_REPOSITORY },
      tag: { type: 'string', default: process.env.RELEASE_TAG },
      'tauri-config': { type: 'string', default: join(projectRoot, 'src-tauri', 'tauri.conf.json') },
      'download-dir': { type: 'string' },
      attempts: { type: 'string', default: '6' },
      'delay-ms': { type: 'string', default: '10000' },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!values['release-json'] || !values.repo || !values.tag) throw new Error('--release-json, --repo (or GITHUB_REPOSITORY) and --tag (or RELEASE_TAG) are required');
  if ([values.manifest, values.url, values.published ? 'published' : undefined].filter(Boolean).length !== 1) {
    throw new Error('Provide exactly one of --manifest <file>, --url <url>, or --published');
  }
  const retry = { attempts: Number(values.attempts), delayMs: Number(values['delay-ms']) };
  const version = values.tag.replace(/^v/, '');
  const failures = [];

  const config = JSON.parse(await readFile(values['tauri-config'], 'utf8'));
  const publicKey = decodeMinisignPublicKey(config.plugins?.updater?.pubkey);

  const release = JSON.parse(await readFile(values['release-json'], 'utf8'));
  if (release.isDraft === true && values.published) failures.push('release is still a draft');

  let latest;
  let source;
  if (values.manifest) {
    source = values.manifest;
    latest = JSON.parse(await readFile(values.manifest, 'utf8'));
  } else {
    source = values.url ?? `https://github.com/${values.repo}/releases/latest/download/latest.json`;
    latest = await (await fetchWithRetry(source, retry)).json();
  }

  const structure = verifyManifestStructure({ release, latest, version, repository: values.repo });
  failures.push(...structure.failures);

  if (values.compare) {
    const reference = JSON.parse(await readFile(values.compare, 'utf8'));
    failures.push(...manifestDifferences(reference, latest).map((message) => `published manifest drifted from the verified draft: ${message}`));
  }

  const platforms = Object.entries(latest.platforms ?? {});
  for (const [platform, data] of platforms) {
    if (!data?.signature) continue;
    for (const message of checkSignatureFormat(publicKey, data.signature)) failures.push(`${platform}: ${message}`);
  }

  const verified = [];
  const fetchArtifacts = values.published || values['check-urls'] || Boolean(values['download-dir']);
  const resolveAsset = createAssetResolver(release.assets ?? [], values.repo);
  if (failures.length === 0 && fetchArtifacts) {
    const downloadDir = values['download-dir'] ? resolve(values['download-dir']) : undefined;
    if (downloadDir) await mkdir(downloadDir, { recursive: true });
    const seen = new Set();
    for (const [platform, data] of platforms) {
      if (!data?.url || !data?.signature || seen.has(data.url)) continue;
      seen.add(data.url);
      try {
        if (downloadDir) {
          const resolved = resolveAsset(data.url);
          // Draft assets are not publicly reachable; fetch them through the
          // authenticated API asset URL so the signature check can run before
          // the release is published.
          const source = release.isDraft === true && resolved.asset?.apiUrl ? resolved.asset.apiUrl : data.url;
          const response = await fetchWithRetry(source, retry);
          const target = join(downloadDir, resolved.name || `${platform}.artifact`);
          await pipeline(Readable.fromWeb(response.body), createWriteStream(target));
          const problems = await verifyArtifactFile(publicKey, data.signature, target);
          for (const problem of problems) failures.push(`${platform}: ${problem}`);
          if (problems.length === 0) verified.push(platform);
        } else {
          await (await fetchWithRetry(data.url, { ...retry, method: 'HEAD' })).body?.cancel();
        }
      } catch (error) {
        failures.push(`${platform}: could not fetch ${data.url}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  console.log(JSON.stringify({
    tag: values.tag,
    manifest: source,
    updaterPlatforms: structure.updaterPlatforms,
    signatureVerifiedPlatforms: verified,
    cryptographicVerification: Boolean(values['download-dir']),
  }, null, 2));
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
