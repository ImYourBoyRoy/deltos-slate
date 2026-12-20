// Svelte tooling (svelte-check/svelte2tsx) still needs the TypeScript JS API, which the native 7.0 package does not ship, while
// using the current native compiler via @typescript/native. Follow its actual
// installed peer contract; do not hard-code a TypeScript major forever.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runCommand } from './upgrade-process.mjs';
import { highestSatisfiableCaretMajor } from './upgrade-plan.mjs';
const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../node_modules/svelte-check/package.json', import.meta.url), 'utf8'));
const range = manifest.peerDependencies?.typescript;
const latestStable = runCommand('pnpm', ['view', 'typescript', 'dist-tags.latest'], root, true);
const major = highestSatisfiableCaretMajor(range, latestStable);
console.log(`Following svelte-check ${manifest.version} TypeScript peer contract: ${range}; newest stable is ${latestStable}; selecting ${major}.x (native alias remains independently current).`);
runCommand('pnpm', ['update', `typescript@${major}`], root);
runCommand('pnpm', ['peers', 'check'], root);
