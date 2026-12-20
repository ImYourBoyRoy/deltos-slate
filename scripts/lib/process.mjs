// ./scripts/lib/process.mjs
/**
 * Shared, shell-free process spawning for project scripts.
 *
 * On Windows, pnpm and npm are usually `.cmd` shims that Node refuses to spawn
 * directly, so those two commands (and only those) are routed through
 * `cmd.exe /d /s /c`. Because cmd.exe re-parses the command line, every token
 * must match a conservative allow-list; filenames and user input never belong
 * in that command line. Unicode or spaced project roots travel via `cwd`.
 * Every other executable is spawned directly with an argument array.
 */
import { spawnSync } from 'node:child_process';

const SHIMMED_COMMANDS = ['pnpm', 'npm'];
const SAFE_WINDOWS_TOKEN = /^[a-zA-Z0-9@_+./\\:=-]+$/;

/** @returns {[string, string[]]} */
export function commandSpec(command, args, platform = process.platform) {
  if (platform === 'win32' && SHIMMED_COMMANDS.includes(command)) {
    if ([command, ...args].some((token) => !SAFE_WINDOWS_TOKEN.test(token))) {
      throw new Error('Unsafe Windows command token');
    }
    return ['cmd.exe', ['/d', '/s', '/c', `${command} ${args.join(' ')}`]];
  }
  return [command, args];
}

/**
 * `spawnSync` with the Windows shim handling above. Never uses `shell: true`.
 * stdout/stderr are strings only when the caller passes an `encoding`, so the
 * result is typed loosely and callers that set one narrow it themselves.
 * @returns {import('node:child_process').SpawnSyncReturns<any>}
 */
export function spawnTool(command, args = [], options = {}) {
  const [executable, argv] = commandSpec(command, args);
  return spawnSync(executable, argv, { windowsHide: true, ...options });
}

/**
 * Run a command, capture its output, and return trimmed stdout. Throws with the
 * command line and the most useful failure detail when it cannot start or exits
 * non-zero. Pass `stdio: 'inherit'` to stream instead of capturing.
 */
export function runTool(command, args = [], options = {}) {
  // `encoding: 'utf8'` is set above, so stdout/stderr are strings (null when stdio is not piped).
  const result = /** @type {import('node:child_process').SpawnSyncReturns<string>} */ (
    spawnTool(command, args, { encoding: 'utf8', stdio: 'pipe', ...options })
  );
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? (result.stderr?.trim() || `exit ${result.status}`);
    throw new Error(`${command} ${args.join(' ')} failed: ${detail}`);
  }
  return result.stdout?.trim() ?? '';
}
