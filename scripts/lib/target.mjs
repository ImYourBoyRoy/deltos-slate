// ./scripts/lib/target.mjs
/**
 * Rust/Tauri target-triple parsing shared by build staging and native smoke.
 *
 * `--target` may be `--target <triple>` or `--target=<triple>`; every other
 * argument is ignored here (build_app.mjs forwards the full list to Tauri).
 */
import { parseArgs } from 'node:util';

const PLATFORMS = ['win32', 'darwin', 'linux'];

export function findTargetTriple(args) {
  const { values } = parseArgs({ args, options: { target: { type: 'string' } }, strict: false, allowPositionals: true });
  return typeof values.target === 'string' ? values.target : undefined;
}

export function platformFromTriple(triple) {
  if (triple.includes('windows')) return 'win32';
  if (triple.includes('apple-darwin')) return 'darwin';
  if (triple.includes('linux')) return 'linux';
  return undefined;
}

export function architectureFromTriple(triple, fallback) {
  if (triple.startsWith('aarch64-')) return 'arm64';
  if (triple.startsWith('x86_64-')) return 'x64';
  if (triple.startsWith('i686-')) return 'ia32';
  return fallback;
}

/**
 * Resolve the requested target for a script. Without `--target` the host is
 * the target. Throws `Unsupported <label> target: ...` for unknown platforms.
 */
export function resolveTarget(args, { label = 'Tauri', hostPlatform = process.platform, hostArch = process.arch } = {}) {
  const targetTriple = findTargetTriple(args);
  const targetPlatform = targetTriple ? platformFromTriple(targetTriple) : hostPlatform;
  const targetArchitecture = targetTriple ? architectureFromTriple(targetTriple, hostArch) : hostArch;
  if (!targetPlatform || !PLATFORMS.includes(targetPlatform)) {
    throw new Error(`Unsupported ${label} target: ${targetTriple ?? hostPlatform}`);
  }
  return {
    targetTriple,
    targetPlatform,
    targetArchitecture,
    binaryName: targetPlatform === 'win32' ? 'markdown-desktop.exe' : 'markdown-desktop',
    platformDirectory: `${targetPlatform}-${targetArchitecture}`,
  };
}
