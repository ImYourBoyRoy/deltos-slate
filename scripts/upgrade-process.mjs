import { commandSpec, runTool } from './lib/process.mjs';

// Only fixed plan tokens enter cmd.exe; never interpolate filenames or user
// values into a shell command. Unicode/spaced project roots travel via cwd.
export { commandSpec };

export function runCommand(command, args, cwd, capture = false) {
  return runTool(command, args, {
    cwd,
    stdio: capture ? 'pipe' : 'inherit',
    env: { ...process.env, RUSTUP_TOOLCHAIN: 'stable' },
  });
}
