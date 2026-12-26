import { describe, expect, it } from 'vitest';
import { renderDataFence } from './data-fences';

const parse = (markup: string) => new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;

describe('data fences', () => {
  it('draws GeoJSON features with north up and labels escaped', () => {
    const figure = parse(renderDataFence('geojson', JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'A <b>' }, geometry: { type: 'Point', coordinates: [-120, 40] } },
        { type: 'Feature', properties: null, geometry: { type: 'Point', coordinates: [-100, 30] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-120, 30], [-100, 30], [-100, 40], [-120, 30]]] } },
      ],
    })));
    const [north, south] = [...figure.querySelectorAll('circle')];
    expect(Number(north?.getAttribute('cy'))).toBeLessThan(Number(south?.getAttribute('cy')));
    expect(figure.querySelector('.data-label')?.textContent).toBe('A <b>');
    expect(figure.querySelectorAll('path.data-area')).toHaveLength(1);
    expect(figure.querySelector('.data-caption')?.textContent).toBe('30°N 120°W to 40°N 100°W');
  });

  it('joins quantized TopoJSON arcs, including reversed ones', () => {
    const figure = parse(renderDataFence('topojson', JSON.stringify({
      type: 'Topology',
      transform: { scale: [1, 1], translate: [10, 20] },
      objects: { shape: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', arcs: [[0, ~1]] }] } },
      arcs: [[[0, 0], [5, 0], [0, 5]], [[0, 0], [0, 5], [5, 0]]],
    })));
    expect(figure.querySelector('path')?.getAttribute('d')?.match(/[ML]/g)).toHaveLength(5);
    expect(figure.querySelector('.data-caption')?.textContent).toBe('20°N 10°E to 25°N 15°E');
  });

  it('draws one shaded facet per STL triangle', () => {
    const facet = (points: string) => `facet normal 0 0 0\nouter loop\n${points}\nendloop\nendfacet\n`;
    const source = `solid x\n${facet('vertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0')}${facet('vertex 0 0 0\nvertex 0 1 0\nvertex 0 0 1e0')}endsolid x`;
    expect(parse(renderDataFence('stl', source)).querySelectorAll('.data-facet')).toHaveLength(2);
  });

  it('explains data it cannot draw', () => {
    expect(() => renderDataFence('geojson', '{')).toThrow();
    expect(() => renderDataFence('geojson', '{"type":"FeatureCollection","features":[]}')).toThrow('no coordinates');
    expect(() => renderDataFence('geojson', '{"type":"Point","coordinates":["a",1]}')).toThrow('pair of numbers');
    expect(() => renderDataFence('stl', 'binary')).toThrow('ASCII');
  });
});
