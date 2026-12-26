// ./src/lib/acceptance-app-support.ts
/**
 * DOM helpers used by the application shell to drive packaged acceptance probes.
 */

export async function waitForRenderedDiagram(
  language: 'mermaid' | 'graphviz',
  timeoutMs = 60_000,
): Promise<boolean> {
  // Diagram enhancement is intentionally lazy. Bring the fixture's diagram
  // into the rendered scrollport before waiting so the packaged probe tests
  // the renderer itself instead of whether the initial viewport happened to
  // intersect the lazy observer's preload margin on a slower runner.
  const source = [...document.querySelectorAll<HTMLPreElement>('.rendered-pane pre')]
    .find((candidate) => candidate.querySelector(`code.language-${language}`));
  source?.scrollIntoView({ block: 'center', inline: 'nearest' });
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const output = [...document.querySelectorAll<HTMLElement>('.diagram-output')]
      .find((candidate) => candidate.dataset.diagramLanguage === language);
    const svg = output?.querySelector<SVGSVGElement>('svg');
    if (svg && svg.querySelector('text') && !svg.querySelector('foreignObject')) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  return false;
}
