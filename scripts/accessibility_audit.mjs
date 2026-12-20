#!/usr/bin/env node
// ./scripts/accessibility_audit.mjs
/**
 * Static accessibility audit of the Svelte sources.
 *
 * Every `.svelte` file under `src/` is parsed with the real `svelte/compiler`
 * AST (never regular expressions over markup), so multi-line tags, `=>` inside
 * event expressions, and nested template blocks are handled by the parser.
 *
 * Per-element rules: explicit `<button type>`, `<img>` alt or aria-hidden,
 * `role="tab"` needs `aria-selected`, and modal `role="dialog"` /
 * `role="alertdialog"` need `aria-modal` and `tabindex`. A spread attribute
 * may supply any attribute, so an element with `{...props}` is not flagged.
 *
 * Project contracts (keyboard handling, inert hidden source pane, focus-visible
 * styling) are asserted against the AST/CSS AST as well.
 *
 * Exit code: 0 when clean, 1 with one `path:line:column: message` per finding
 * on stderr. Usage: node scripts/accessibility_audit.mjs
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, parseCss } from 'svelte/compiler';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MODAL_ROLES = new Set(['dialog', 'alertdialog']);

function lineColumn(source, offset) {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') {
      line += 1;
      lineStart = index + 1;
    }
  }
  return `${line}:${offset - lineStart + 1}`;
}

/** Find a named attribute on an element-like node (directives are ignored). */
function attribute(node, name) {
  return node.attributes?.find((candidate) => candidate.type === 'Attribute' && candidate.name === name);
}

const hasSpread = (node) => node.attributes?.some((candidate) => candidate.type === 'SpreadAttribute') ?? false;

/** The attribute's value when it is a plain string, otherwise `undefined`. */
function staticValue(attr) {
  if (!attr) return undefined;
  if (attr.value === true) return '';
  const parts = Array.isArray(attr.value) ? attr.value : [attr.value];
  if (parts.every((part) => part.type === 'Text')) return parts.map((part) => part.data).join('');
  return undefined;
}

/** Source text of a single `{expression}` attribute value, trimmed. */
function expressionText(source, attr) {
  if (!attr || attr.value === true) return undefined;
  const parts = Array.isArray(attr.value) ? attr.value : [attr.value];
  if (parts.length !== 1 || parts[0].type !== 'ExpressionTag') return undefined;
  return source.slice(parts[0].expression.start, parts[0].expression.end).trim();
}

function parseSvelte(source, filename) {
  return parse(source, { modern: true, filename });
}

/**
 * Depth-first walk over every AST node (any object with a string `type`).
 * `svelte/compiler` no longer ships a walker, and the project deliberately
 * adds no dependency for one; this also visits nodes nested in blocks,
 * snippets, and expressions, which keeps the audit from missing markup.
 */
function walkNodes(root, visit) {
  const seen = new WeakSet();
  const step = (value) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) step(item);
      return;
    }
    if (typeof value.type === 'string') visit(value);
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'metadata') step(child);
    }
  };
  step(root);
}

const ELEMENT_TYPES = new Set(['RegularElement', 'SvelteElement', 'SvelteWindow', 'SvelteDocument', 'SvelteBody', 'Component']);

/** Run `visit(node)` for every element-like template node in a parsed file. */
function walkElements(ast, visit) {
  walkNodes(ast.fragment, (node) => {
    if (ELEMENT_TYPES.has(node.type)) visit(node);
  });
}

/**
 * Per-element findings for one Svelte source string. Returns
 * `['path:line:column: message', ...]`.
 */
export function auditSvelteSource(source, relativePath) {
  const failures = [];
  const report = (node, message) => failures.push(`${relativePath}:${lineColumn(source, node.start)}: ${message}`);
  let ast;
  try {
    ast = parseSvelte(source, relativePath);
  } catch (error) {
    return [`${relativePath}: could not be parsed by svelte/compiler: ${error instanceof Error ? error.message : error}`];
  }
  walkElements(ast, (node) => {
    if (node.type !== 'RegularElement') return;
    const spread = hasSpread(node);
    if (node.name === 'button' && !attribute(node, 'type') && !spread) {
      report(node, 'button is missing an explicit type');
    }
    if (node.name === 'img' && !attribute(node, 'alt') && !attribute(node, 'aria-hidden') && !spread) {
      report(node, 'image is missing alt or aria-hidden');
    }
    const role = staticValue(attribute(node, 'role'));
    if (role === 'tab' && !attribute(node, 'aria-selected') && !spread) {
      report(node, 'tab is missing aria-selected');
    }
    if (MODAL_ROLES.has(role) && !spread && (!attribute(node, 'aria-modal') || !attribute(node, 'tabindex'))) {
      report(node, `${role} is missing modal focus metadata (aria-modal and tabindex)`);
    }
  });
  return failures;
}

/** True when some element in `ast` satisfies `predicate(node)`. */
function someElement(ast, predicate) {
  let found = false;
  walkElements(ast, (node) => {
    if (!found && predicate(node)) found = true;
  });
  return found;
}

function hasSelector(cssAst, type, pseudo) {
  let found = false;
  walkNodes(cssAst, (node) => {
    if (node.type !== 'ComplexSelector') return;
    for (const part of node.children) {
      const names = part.selectors.map((selector) => `${selector.type}:${selector.name}`);
      if (names.includes(`TypeSelector:${type}`) && names.includes(`PseudoClassSelector:${pseudo}`)) found = true;
    }
  });
  return found;
}

/**
 * Project keyboard/accessibility contracts. `files` maps a project-relative
 * path to `{ source, ast }` for each parsed Svelte file; `stylesheets` is a list
 * of `{ path, source }` CSS files.
 */
export function auditContracts(files, stylesheets) {
  const failures = [];
  const handler = (source, node, eventName, identifier) => expressionText(source, attribute(node, eventName)) === identifier;
  const anyFile = (predicate) => [...files].some(([path, entry]) => predicate(path, entry));
  const fileEntry = (suffix) => [...files].find(([path]) => path.replaceAll('\\', '/').endsWith(suffix))?.[1];

  const app = fileEntry('src/App.svelte');
  if (!app || !someElement(app.ast, (node) => node.type === 'SvelteWindow' && handler(app.source, node, 'onkeydown', 'handleKeydown'))) {
    failures.push('App.svelte: missing keyboard/accessibility contract <svelte:window onkeydown={handleKeydown}>');
  }
  const contextMenu = fileEntry('src/components/ContextMenu.svelte');
  if (!contextMenu || !someElement(contextMenu.ast, (node) => handler(contextMenu.source, node, 'onkeydown', 'onKeydown'))) {
    failures.push('ContextMenu.svelte: missing keyboard/accessibility contract onkeydown={onKeydown}');
  }
  if (!anyFile((_path, { source, ast }) => someElement(ast, (node) => handler(source, node, 'onkeydown', 'onTablistKeydown')))) {
    failures.push('Workspace/inspector components: missing keyboard/accessibility contract onkeydown={onTablistKeydown}');
  }
  const surface = fileEntry('src/components/DocumentSurface.svelte');
  const hiddenSourcePane = (source, node) => expressionText(source, attribute(node, 'aria-hidden')) === '!sourceViewVisible'
    && expressionText(source, attribute(node, 'inert')) === '!sourceViewVisible';
  if (!surface || !someElement(surface.ast, (node) => hiddenSourcePane(surface.source, node))) {
    failures.push('DocumentSurface.svelte: missing keyboard/accessibility contract aria-hidden={!sourceViewVisible} inert={!sourceViewVisible}');
  }
  const focusStyled = stylesheets.some(({ path, source }) => {
    try {
      return hasSelector(parseCss(source), 'button', 'focus-visible');
    } catch (error) {
      failures.push(`${path}: could not be parsed as CSS: ${error instanceof Error ? error.message : error}`);
      return false;
    }
  });
  if (!focusStyled) failures.push('src/styles: missing keyboard/accessibility contract button:focus-visible');
  return failures;
}

async function collect(directory, extension, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) await collect(full, extension, found);
    else if (entry.name.endsWith(extension)) found.push(full);
  }
  return found;
}

/** Audit the whole project. Returns `{ failures, fileCount }`. */
export async function auditProject(root = projectRoot) {
  const sourceRoot = join(root, 'src');
  const svelteFiles = (await collect(sourceRoot, '.svelte')).sort();
  const failures = [];
  const parsed = new Map();
  for (const file of svelteFiles) {
    const source = await readFile(file, 'utf8');
    const path = relative(root, file).replaceAll('\\', '/');
    failures.push(...auditSvelteSource(source, path));
    try {
      parsed.set(path, { source, ast: parseSvelte(source, path) });
    } catch {
      // Already reported by auditSvelteSource.
    }
  }
  const stylesheets = [];
  for (const file of (await collect(sourceRoot, '.css')).sort()) {
    stylesheets.push({ path: relative(root, file).replaceAll('\\', '/'), source: await readFile(file, 'utf8') });
  }
  failures.push(...auditContracts(parsed, stylesheets));
  return { failures, fileCount: svelteFiles.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { failures, fileCount } = await auditProject();
  if (failures.length) {
    console.error(failures.join('\n'));
    console.error(`\nAccessibility source audit failed: ${failures.length} finding(s) in ${fileCount} Svelte files.`);
    process.exit(1);
  }
  console.log(`Accessibility source audit passed: ${fileCount} Svelte files checked.`);
}
