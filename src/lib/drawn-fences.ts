/** Code fences that are shown as a picture instead of text. */
const DRAWN_FENCES = new Map([
  ['mermaid', 'Mermaid diagram'],
  ['dot', 'Graphviz diagram'],
  ['graphviz', 'Graphviz diagram'],
  ['geojson', 'GeoJSON map'],
  ['topojson', 'TopoJSON map'],
  ['stl', '3D model'],
]);

export function isDrawnFence(language: string): boolean {
  return DRAWN_FENCES.has(language.toLowerCase());
}

/** What the picture is, for labels: `Mermaid diagram`, `GeoJSON map`. */
export function drawnFenceLabel(language: string | undefined): string {
  return DRAWN_FENCES.get(language?.toLowerCase() ?? '') ?? 'Diagram';
}
