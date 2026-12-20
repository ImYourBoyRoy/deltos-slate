#!/usr/bin/env node
// ./scripts/update-wcagate.mjs
/**
 * Keep WCAGate on the unpinned GitHub latest specifier.
 * Run: node scripts/update-wcagate.mjs
 * Inputs: package.json devDependency. Output: writes
 * github:imyourboyroy/WCAGate with no commit or tag pin.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const WCAGATE_PACKAGE = "@imyourboyroy/wcagate";
export const WCAGATE_SPEC = "github:imyourboyroy/WCAGate";

export function updateManifest(manifest) {
  const current = manifest.devDependencies?.[WCAGATE_PACKAGE];
  if (typeof current !== "string") {
    throw new Error(`Missing ${WCAGATE_PACKAGE} devDependency`);
  }
  manifest.devDependencies[WCAGATE_PACKAGE] = WCAGATE_SPEC;
  return current;
}

function run() {
  const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const manifestPath = join(projectRoot, "package.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const previous = updateManifest(manifest);
  if (previous === WCAGATE_SPEC) {
    console.log(`WCAGate already uses ${WCAGATE_SPEC}.`);
    return;
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Updated ${WCAGATE_PACKAGE}: ${previous} -> ${WCAGATE_SPEC}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run();
}
