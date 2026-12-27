/** The big map is laid out in units of 1/560 of its side, whatever size it is shown at. */
export const CANVAS_PX = 560;
/** Left free round the city, both sides together. */
const MARGIN_PX = 24;

/** What the big map shows: the point in its middle and how close it is. */
export interface MapView {
  panX: number;
  panZ: number;
  zoom: number;
  /** Half the side of the city, m. */
  halfExtent: number;
}

export const mapPxPerMeter = (v: Readonly<Pick<MapView, 'zoom' | 'halfExtent'>>) => ((CANVAS_PX - MARGIN_PX) / Math.max(1, v.halfExtent * 2)) * v.zoom;

/** Where a place in the world is on the map, in map units. */
export function worldToMap(v: Readonly<MapView>, x: number, z: number): { x: number; y: number } {
  const s = mapPxPerMeter(v);
  return { x: CANVAS_PX * 0.5 + (x - v.panX) * s, y: CANVAS_PX * 0.5 + (z - v.panZ) * s };
}

/** The place in the world at a point of the map, given as shares (0..1) of its side. */
export function mapToWorld(v: Readonly<MapView>, shareX: number, shareY: number): { x: number; z: number } {
  const s = mapPxPerMeter(v);
  return { x: v.panX + ((shareX - 0.5) * CANVAS_PX) / s, z: v.panZ + ((shareY - 0.5) * CANVAS_PX) / s };
}

/** The coordinates at that point as they are shown, or null off the map or outside the city. */
export function coordinatesAt(v: Readonly<MapView>, shareX: number, shareY: number): string | null {
  if (shareX < 0 || shareX > 1 || shareY < 0 || shareY > 1) return null;
  const { x, z } = mapToWorld(v, shareX, shareY);
  return Math.abs(x) <= v.halfExtent && Math.abs(z) <= v.halfExtent ? coordinateText(x, z) : null;
}

/** "121 m, 380 m": east and south of the middle of the city. */
export const coordinateText = (x: number, z: number) => `${Math.round(x)} m, ${Math.round(z)} m`;
