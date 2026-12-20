/** Declarative, testable full-upgrade contract. No I/O on import. */
import { parseArgs } from 'node:util';

export const MIN_PNPM = '12.3.4';

export function highestCaretMajor(range) {
  if (typeof range !== 'string') throw new Error('Missing TypeScript peer contract');
  const majors = range.split('||').map((part) => {
    const match = part.trim().match(/^\^(\d+)\.\d+\.\d+$/);
    if (!match) throw new Error(`Unsupported TypeScript peer contract: ${range}; review required`);
    return Number(match[1]);
  });
  return Math.max(...majors);
}

/**
 * Highest caret-major in a peer range whose lower bound a stable release already satisfies.
 * svelte-check 4.8 declares `^5.0.0 || ^6.0.0 || ^7.1.0`; while TypeScript's newest stable is
 * 7.0.x, the 7.1 branch is unreachable without a prerelease, so the answer stays 6.
 */
export function highestSatisfiableCaretMajor(range, latestStable) {
  if (typeof range !== 'string') throw new Error('Missing TypeScript peer contract');
  let best = -1;
  for (const part of range.split('||')) {
    const match = part.trim().match(/^\^(\d+)\.(\d+)\.(\d+)$/);
    if (!match) throw new Error(`Unsupported TypeScript peer contract: ${range}; review required`);
    if (versionAtLeast(latestStable, `${match[1]}.${match[2]}.${match[3]}`)) best = Math.max(best, Number(match[1]));
  }
  if (best < 0) throw new Error(`No stable release satisfies the TypeScript peer contract: ${range}`);
  return best;
}

export function assertMermaidCompatibility(range) {
  if (typeof range !== 'string') throw new Error('Missing Mermaid dependency range');
  const match = range.trim().match(/^\^(\d+)\.\d+\.\d+$/);
  if (!match) throw new Error(`Unsupported Mermaid dependency range: ${range}; review required`);
  const major = Number(match[1]);
  if (major > 12) {
    throw new Error(
      'Mermaid majors after 12 are not automatic upgrades for this desktop target: review the '
      + 'browser floor, WebView support, and diagram defaults before moving beyond Mermaid 12.',
    );
  }
}

export function versionAtLeast(actual, minimum) {
  const parse = (value) => {
    if (!/^\d+\.\d+\.\d+$/.test(value)) throw new Error(`Expected stable version, got ${value}`);
    return value.split('.').map(Number);
  };
  const a = parse(actual), b = parse(minimum);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

const USAGE = 'Use full:upgrade [--dry-run | --help | --restore run-ID]';

export function parseUpgradeArgs(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { help: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, restore: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new Error(USAGE);
  }
  const given = Object.keys(values);
  if (given.length === 0) return { apply: true };
  if (given.length !== 1) throw new Error(USAGE);
  if (typeof values.restore === 'string') {
    if (!/^run-[a-zA-Z0-9-]+$/.test(values.restore)) throw new Error(USAGE);
    return { restore: values.restore };
  }
  return { [given[0]]: true };
}

/** @returns {Array<[string, string[]]>} */
export function upgradePlan(platform = process.platform) {
  return [
    ['node', ['scripts/update-pnpm.mjs']],
    ['rustup', ['update', 'stable']],
    ['rustup', ['component', 'add', 'rustfmt', 'clippy', '--toolchain', 'stable']],
    ['node', ['scripts/verify-toolchains.mjs']],
    ['node', ['scripts/sync-rust-minimum.mjs']],
    ['cargo', ['+stable', 'install', 'cargo-edit', '--locked']],
    ['cargo', ['+stable', 'install', 'cargo-audit', '--locked']],
    ['cargo', ['+stable', 'install', 'cargo-deny', '--locked']],
    ['pnpm', ['update', '--latest', '--include-github-actions']],
    ['node', ['scripts/update-wcagate.mjs']],
    ['pnpm', ['install', '--lockfile-only']],
    ['node', ['scripts/normalize-workflow-comments.mjs']],
    ['node', ['scripts/align-typescript.mjs']],
    ['cargo', ['+stable', 'upgrade', '--manifest-path', 'src-tauri/Cargo.toml', '--incompatible', 'allow', '--pinned', 'allow']],
    ['cargo', ['+stable', 'update', '--manifest-path', 'src-tauri/Cargo.toml']],
    ['pnpm', ['install', '--frozen-lockfile']],
    ['node', ['scripts/report-upgrade-limits.mjs']],
    ['pnpm', ['verify:dependencies']],
    ['pnpm', ['tauri', 'build']],
    ['node', ['scripts/packaged_acceptance.mjs', '--binary', `src-tauri/target/release/markdown-desktop${platform === 'win32' ? '.exe' : ''}`, '--require-binary']],
  ];
}
