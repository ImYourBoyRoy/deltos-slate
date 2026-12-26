/**
 * Offline drawings for the data fences GitHub renders: `geojson`, `topojson`
 * and ASCII `stl`. Each returns plain SVG markup that the caller sanitizes.
 * There are no map tiles, because those would need the network.
 */

export const DATA_FENCES = ['geojson', 'topojson', 'stl'] as const;
export type DataFence = (typeof DATA_FENCES)[number];

const WIDTH = 720;
const HEIGHT = 440;
const PADDING = 28;
const MAX_POINTS = 200_000;
const MAX_TRIANGLES = 20_000;

type Position = [number, number];
type Shape = { kind: 'point' | 'line' | 'area'; rings: Position[][]; label: string };
type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const round = (value: number) => Math.round(value * 100) / 100;

function position(value: unknown): Position {
  const [x, y] = list(value);
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('a coordinate is not a pair of numbers');
  }
  return [x, y];
}

function labelOf(properties: unknown): string {
  if (!isObject(properties)) return '';
  const value = properties.name ?? properties.title ?? properties.NAME ?? properties.id;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function collectGeoJson(value: unknown, label: string, shapes: Shape[], depth = 0): void {
  if (!isObject(value) || depth > 20) return;
  const coordinates = list(value.coordinates);
  const line = (entry: unknown) => list(entry).map(position);
  switch (value.type) {
    case 'FeatureCollection': list(value.features).forEach((feature) => collectGeoJson(feature, label, shapes, depth + 1)); break;
    case 'Feature': collectGeoJson(value.geometry, labelOf(value.properties), shapes, depth + 1); break;
    case 'GeometryCollection': list(value.geometries).forEach((geometry) => collectGeoJson(geometry, label, shapes, depth + 1)); break;
    case 'Point': shapes.push({ kind: 'point', rings: [[position(value.coordinates)]], label }); break;
    case 'MultiPoint': shapes.push({ kind: 'point', rings: [line(coordinates)], label }); break;
    case 'LineString': shapes.push({ kind: 'line', rings: [line(coordinates)], label }); break;
    case 'MultiLineString': shapes.push({ kind: 'line', rings: coordinates.map(line), label }); break;
    case 'Polygon': shapes.push({ kind: 'area', rings: coordinates.map(line), label }); break;
    case 'MultiPolygon': coordinates.forEach((polygon) => shapes.push({ kind: 'area', rings: list(polygon).map(line), label })); break;
    default: throw new Error(`unknown GeoJSON type ${JSON.stringify(value.type ?? null)}`);
  }
}

/** Turn a TopoJSON topology into GeoJSON geometry by joining its shared arcs. */
function topologyToGeoJson(topology: Json): Json {
  const transform = isObject(topology.transform) ? topology.transform : null;
  const [scaleX, scaleY] = transform ? position(transform.scale) : [1, 1];
  const [moveX, moveY] = transform ? position(transform.translate) : [0, 0];
  const arcs = list(topology.arcs).map((arc) => {
    let x = 0;
    let y = 0;
    return list(arc).map((point): Position => {
      const [px, py] = position(point);
      if (!transform) return [px, py];
      x += px;
      y += py;
      return [x * scaleX + moveX, y * scaleY + moveY];
    });
  });
  const join = (indexes: unknown): Position[] => {
    const points: Position[] = [];
    for (const index of list(indexes)) {
      if (typeof index !== 'number') throw new Error('an arc reference is not a number');
      const arc = arcs[index < 0 ? ~index : index];
      if (!arc) throw new Error('an arc reference is out of range');
      const ordered = index < 0 ? [...arc].reverse() : arc;
      points.push(...(points.length ? ordered.slice(1) : ordered));
    }
    return points;
  };
  const place = (value: unknown): Position => {
    const [x, y] = position(value);
    return [x * scaleX + moveX, y * scaleY + moveY];
  };
  const geometry = (value: unknown, depth = 0): Json | null => {
    if (!isObject(value) || depth > 20) return null;
    const refs = list(value.arcs);
    switch (value.type) {
      case 'GeometryCollection':
        return { type: 'FeatureCollection', features: list(value.geometries).map((entry) => ({
          type: 'Feature', properties: isObject(entry) ? entry.properties : null, geometry: geometry(entry, depth + 1),
        })) };
      case 'Point': return { type: 'Point', coordinates: place(value.coordinates) };
      case 'MultiPoint': return { type: 'MultiPoint', coordinates: list(value.coordinates).map(place) };
      case 'LineString': return { type: 'LineString', coordinates: join(refs) };
      case 'MultiLineString': return { type: 'MultiLineString', coordinates: refs.map(join) };
      case 'Polygon': return { type: 'Polygon', coordinates: refs.map(join) };
      case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: refs.map((polygon) => list(polygon).map(join)) };
      default: return null;
    }
  };
  return {
    type: 'FeatureCollection',
    features: Object.values(isObject(topology.objects) ? topology.objects : {})
      .map((entry) => ({ type: 'Feature', properties: isObject(entry) ? entry.properties : null, geometry: geometry(entry) })),
  };
}

function svg(body: string, label: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" class="data-figure"><title>${escapeXml(label)}</title>${body}</svg>`;
}

/** Longitude/latitude on a Web Mercator plane, the projection web maps use. */
function mercator([longitude, latitude]: Position): Position {
  const clamped = Math.max(-85.05, Math.min(85.05, latitude));
  return [longitude, -(180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360))];
}

function mapSvg(root: unknown): string {
  const shapes: Shape[] = [];
  collectGeoJson(root, '', shapes);
  const authored = shapes.flatMap((shape) => shape.rings.flat());
  if (!authored.length) throw new Error('it has no coordinates');
  if (authored.length > MAX_POINTS) throw new Error('it has too many points to draw here');
  const extent = (points: Position[], axis: 0 | 1) => points.reduce<Position>(
    ([low, high], point) => [Math.min(low, point[axis]), Math.max(high, point[axis])], [Infinity, -Infinity]);
  const projected = authored.map(mercator);
  const [minX, maxX] = extent(projected, 0);
  const [minY, maxY] = extent(projected, 1);
  const scale = Math.min((WIDTH - PADDING * 2) / (maxX - minX || 0.01), (HEIGHT - PADDING * 2) / (maxY - minY || 0.01));
  const offsetX = (WIDTH - (maxX - minX) * scale) / 2;
  const offsetY = (HEIGHT - (maxY - minY) * scale) / 2;
  const place = (point: Position): Position => {
    const [x, y] = mercator(point);
    return [round((x - minX) * scale + offsetX), round((y - minY) * scale + offsetY)];
  };
  const order = { area: 0, line: 1, point: 2 };
  const body = [...shapes].sort((left, right) => order[left.kind] - order[right.kind]).map((shape) => {
    const title = shape.label ? `<title>${escapeXml(shape.label)}</title>` : '';
    if (shape.kind === 'point') {
      return shape.rings.flat().map((point) => {
        const [x, y] = place(point);
        const text = shape.label ? `<text class="data-label" x="${x + 9}" y="${y + 4}">${escapeXml(shape.label)}</text>` : '';
        return `<circle class="data-point" cx="${x}" cy="${y}" r="5">${title}</circle>${text}`;
      }).join('');
    }
    const path = shape.rings.filter((ring) => ring.length)
      .map((ring) => `M${ring.map((point) => place(point).join(' ')).join('L')}${shape.kind === 'area' ? 'Z' : ''}`).join('');
    return `<path class="data-${shape.kind}" d="${path}"${shape.kind === 'area' ? ' fill-rule="evenodd"' : ''}>${title}</path>`;
  }).join('');
  const [west, east] = extent(authored, 0);
  const [south, north] = extent(authored, 1);
  const degrees = (value: number, positive: string, negative: string) => `${Math.abs(round(value))}°${value < 0 ? negative : positive}`;
  const bounds = `${degrees(south, 'N', 'S')} ${degrees(west, 'E', 'W')} to ${degrees(north, 'N', 'S')} ${degrees(east, 'E', 'W')}`;
  return svg(
    `<rect class="data-frame" x="0.5" y="0.5" width="${WIDTH - 1}" height="${HEIGHT - 1}"></rect>${body}<text class="data-caption" x="10" y="${HEIGHT - 10}">${bounds}</text>`,
    `Map, ${bounds}`,
  );
}

type Vector = [number, number, number];

function stlSvg(source: string): string {
  if (!/^\s*solid\b/i.test(source)) throw new Error('only ASCII STL starting with "solid" can be drawn');
  const vertices = [...source.matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/gi)]
    .map((match): Vector => [Number(match[1]), Number(match[2]), Number(match[3])]);
  if (!vertices.length || vertices.length % 3) throw new Error('its facets are incomplete');
  if (vertices.some((vertex) => vertex.some((value) => !Number.isFinite(value)))) throw new Error('a vertex is not a number');
  if (vertices.length / 3 > MAX_TRIANGLES) throw new Error('the model has too many facets to draw here');
  // A fixed three-quarter view, z up, the way slicers and GitHub open a model.
  const turn = Math.PI / 5;
  const tilt = Math.PI / 6;
  const rotate = ([x, y, z]: Vector): Vector => {
    const across = x * Math.cos(turn) - y * Math.sin(turn);
    const away = x * Math.sin(turn) + y * Math.cos(turn);
    return [across, away * Math.sin(tilt) - z * Math.cos(tilt), away * Math.cos(tilt) + z * Math.sin(tilt)];
  };
  const points = vertices.map(rotate);
  const bound = (axis: 0 | 1) => points.reduce<Position>(([low, high], point) => [Math.min(low, point[axis]), Math.max(high, point[axis])], [Infinity, -Infinity]);
  const [minX, maxX] = bound(0);
  const [minY, maxY] = bound(1);
  const scale = Math.min((WIDTH - PADDING * 2) / (maxX - minX || 1), (HEIGHT - PADDING * 2) / (maxY - minY || 1));
  const offsetX = (WIDTH - (maxX - minX) * scale) / 2;
  const offsetY = (HEIGHT - (maxY - minY) * scale) / 2;
  const facets = [];
  for (let index = 0; index < points.length; index += 3) {
    const [a, b, c] = points.slice(index, index + 3) as [Vector, Vector, Vector];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
    const length = Math.hypot(...normal) || 1;
    // Facet order varies between exporters, so light both sides alike.
    const light = Math.abs(normal[0] * 0.35 - normal[1] * 0.75 - normal[2] * 0.55) / length;
    facets.push({
      depth: a[2] + b[2] + c[2],
      shade: round(0.35 + 0.65 * Math.min(1, light)),
      path: [a, b, c].map(([x, y]) => `${round((x - minX) * scale + offsetX)},${round((y - minY) * scale + offsetY)}`).join(' '),
    });
  }
  facets.sort((left, right) => right.depth - left.depth);
  const body = facets.map((facet) => `<polygon class="data-facet-back" points="${facet.path}"></polygon><polygon class="data-facet" fill-opacity="${facet.shade}" points="${facet.path}"></polygon>`).join('');
  return svg(`<rect class="data-frame" x="0.5" y="0.5" width="${WIDTH - 1}" height="${HEIGHT - 1}"></rect>${body}`, `3D model with ${facets.length} facets`);
}

/** Draw one data fence. Throws an Error with a readable reason. */
export function renderDataFence(language: DataFence, source: string): string {
  if (language === 'stl') return stlSvg(source);
  const parsed: unknown = JSON.parse(source);
  if (!isObject(parsed)) throw new Error('it is not a JSON object');
  return mapSvg(parsed.type === 'Topology' ? topologyToGeoJson(parsed) : parsed);
}
