import type { TextureMipStreamer } from './mipStreamer';

export type TextureHandle = WebGLTexture;

function downsampleForInitialMip(src: HTMLCanvasElement, factor = 4): HTMLCanvasElement {
  const w = Math.max(4, Math.floor(src.width / factor));
  const h = Math.max(4, Math.floor(src.height / factor));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, 0, 0, w, h);
  }
  return c;
}

function uploadCanvasTexture(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  repeat = true,
  nearest = true,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) {
    throw new Error('Failed to create WebGL2 texture');
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);

  const filter = nearest ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  if (nearest) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
  } else {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  }

  const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  return [canvas, ctx];
}

export interface ProceduralTextureSet {
  white: WebGLTexture;
  asphaltGrid: WebGLTexture;
  asphaltRoad: WebGLTexture;
  asphaltPlain: WebGLTexture;
  /** The road texture without a centreline, for one-way roads. */
  asphaltOneWay: WebGLTexture;
  sidewalkTile: WebGLTexture;
  rampHazard: WebGLTexture;
  crateWood: WebGLTexture;
  concreteWall: WebGLTexture;
  barrelStripe: WebGLTexture;
  tireTread: WebGLTexture;
  buildingBrick: WebGLTexture;
  buildingGlass: WebGLTexture;
  buildingLimestone: WebGLTexture;
  grassPark: WebGLTexture;
  waterRiver: WebGLTexture;
  bridgeDeck: WebGLTexture;
  hydrantRed: WebGLTexture;
}

/** Texture generators; the names match `TextureGenerator` in `@metro/content`. */
export type TextureGeneratorName = 'facade' | 'road' | 'paving' | 'hazard' | 'concrete' | 'grass' | 'water' | 'steel-deck';

/** What a generator paints with. Colours are `#rrggbb`; a missing one falls back to the generator's own. */
export interface TextureLook {
  generator: TextureGeneratorName;
  base: string;
  accent?: string;
  detail?: string;
  highlight?: string;
  seed?: number;
}

/** The texture slots a theme repaints; the rest (props, tyres, the proving-ground grid) stay fixed. */
export type ThemedTextureSlot =
  | 'asphaltRoad'
  | 'sidewalkTile'
  | 'rampHazard'
  | 'concreteWall'
  | 'buildingBrick'
  | 'buildingGlass'
  | 'buildingLimestone'
  | 'grassPark'
  | 'waterRiver'
  | 'bridgeDeck';

export type ThemedTextureLooks = Record<ThemedTextureSlot, TextureLook>;

function rgbOf(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
function shade(rgb: readonly [number, number, number], d: number): string {
  return `rgb(${clampByte(rgb[0] + d)}, ${clampByte(rgb[1] + d)}, ${clampByte(rgb[2] + d)})`;
}

function createWindowFacade(
  bg: string,
  frame: string,
  winDark: string,
  winLit: string,
  seed: number,
): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(64);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 64, 64);

  // Horizontal architectural floor spandrels + shadow under-bevel
  ctx.fillStyle = frame;
  for (let y = 0; y < 64; y += 16) {
    ctx.fillRect(0, y, 64, 3);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(0, y + 3, 64, 1);
    ctx.fillStyle = frame;
  }

  // 4x4 window grid per tile. Alpha < 1 marks windows that light up after dark.
  const lit = rgbOf(winLit);
  const dark = rgbOf(winDark);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const h = ((row * 31 + col * 17 + seed) * 1103515245) & 255;
      const night = ((row * 13 + col * 7 + seed * 3 + 5) * 2654435761) & 255;
      ctx.fillStyle = frame;
      ctx.fillRect(col * 16 + 2, row * 16 + 3, 12, 11);
      ctx.clearRect(col * 16 + 3, row * 16 + 4, 10, 9);
      if (h > 195) ctx.fillStyle = `rgba(${lit[0]}, ${lit[1]}, ${lit[2]}, 0.78)`;
      else if (night > 165) ctx.fillStyle = `rgba(${dark[0]}, ${dark[1]}, ${dark[2]}, 0.84)`;
      else ctx.fillStyle = winDark;
      ctx.fillRect(col * 16 + 3, row * 16 + 4, 10, 9);
      // Subtle top glass reflection band (opaque so unlit windows keep sky sheen)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(col * 16 + 3, row * 16 + 4, 10, 2);
    }
  }
  return c;
}

/**
 * Paints one themed texture. Noise generators vary each cell a few steps around
 * `base`. `oneWay` paints a road whose lanes all run the same way.
 */
export function paintTexture(look: TextureLook, oneWay = false): HTMLCanvasElement {
  const base = rgbOf(look.base);
  switch (look.generator) {
    case 'facade':
      return createWindowFacade(look.base, look.accent ?? '#1e293b', look.detail ?? '#334155', look.highlight ?? '#fde68a', look.seed ?? 0);

    case 'road': {
      // Asphalt with subtle wheel-track wear, double yellow centreline, dashed lane lines and shoulder lines.
      // A one-way road has no yellow: one dashed line between its two lanes.
      const [c, ctx] = makeCanvas(128);
      for (let y = 0; y < 128; y += 2) {
        for (let x = 0; x < 128; x += 2) {
          const hash = ((x * 49979687) ^ (y * 67867967)) & 255;
          // Polished tire tracks down left & right lanes
          const wearL = Math.exp(-Math.pow((x - 32) / 14, 2)) * 5;
          const wearR = Math.exp(-Math.pow((x - 96) / 14, 2)) * 5;
          ctx.fillStyle = shade(base, (hash % 14) - 7 - (wearL + wearR));
          ctx.fillRect(x, y, 2, 2);
        }
      }
      if (!oneWay) {
        // Double yellow centerline
        ctx.fillStyle = look.accent ?? '#eab308';
        ctx.fillRect(61, 0, 2, 128);
        ctx.fillRect(65, 0, 2, 128);
      }
      // Dashed white multi-lane dividers
      ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
      for (let y = 8; y < 128; y += 32) {
        if (oneWay) {
          ctx.fillRect(63, y, 2, 14);
          continue;
        }
        ctx.fillRect(31, y, 2, 14);
        ctx.fillRect(95, y, 2, 14);
      }
      // Crisp shoulder lines
      ctx.fillStyle = look.highlight ?? '#cbd5e1';
      ctx.fillRect(4, 0, 2, 128);
      ctx.fillRect(122, 0, 2, 128);
      return c;
    }

    case 'paving': {
      const [c, ctx] = makeCanvas(64);
      for (let y = 0; y < 64; y += 4) {
        for (let x = 0; x < 64; x += 4) {
          ctx.fillStyle = shade(base, ((x * 23 + y * 57) % 14) - 7);
          ctx.fillRect(x, y, 4, 4);
        }
      }
      ctx.strokeStyle = look.accent ?? '#6b7280';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, 62, 62);
      ctx.beginPath();
      ctx.moveTo(32, 0);
      ctx.lineTo(32, 64);
      ctx.moveTo(0, 32);
      ctx.lineTo(64, 32);
      ctx.lineWidth = 1;
      ctx.stroke();
      return c;
    }

    case 'hazard': {
      const [c, ctx] = makeCanvas(64);
      ctx.fillStyle = look.base;
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = look.accent ?? '#1e293b';
      for (let i = -64; i < 128; i += 32) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + 16, 0);
        ctx.lineTo(i + 80, 64);
        ctx.lineTo(i + 64, 64);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = look.highlight ?? '#fbbf24';
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, 60, 60);
      return c;
    }

    case 'concrete': {
      // Concrete with a painted curb: two bands along the bottom edge.
      const [c, ctx] = makeCanvas(64);
      for (let y = 0; y < 64; y += 4) {
        for (let x = 0; x < 64; x += 4) {
          ctx.fillStyle = shade(base, ((x * 37 + y * 91) % 16) - 8);
          ctx.fillRect(x, y, 4, 4);
        }
      }
      ctx.fillStyle = look.accent ?? '#ef4444';
      ctx.fillRect(0, 50, 64, 7);
      ctx.fillStyle = look.highlight ?? '#f8fafc';
      ctx.fillRect(0, 57, 64, 7);
      return c;
    }

    case 'grass': {
      const [c, ctx] = makeCanvas(64);
      for (let y = 0; y < 64; y += 2) {
        for (let x = 0; x < 64; x += 2) {
          ctx.fillStyle = shade(base, ((x * 53 + y * 97) % 20) - 10);
          ctx.fillRect(x, y, 2, 2);
        }
      }
      return c;
    }

    case 'water': {
      const [c, ctx] = makeCanvas(64);
      ctx.fillStyle = look.base;
      ctx.fillRect(0, 0, 64, 64);
      for (let y = 0; y < 64; y += 4) {
        for (let x = 0; x < 64; x += 8) {
          const wave = (x * 13 + y * 29) % 16 > 10;
          ctx.fillStyle = wave ? (look.accent ?? '#38bdf8') : (look.detail ?? '#1e40af');
          ctx.fillRect(x, y, 6, 2);
        }
      }
      return c;
    }

    case 'steel-deck': {
      const [c, ctx] = makeCanvas(64);
      ctx.fillStyle = look.base;
      ctx.fillRect(0, 0, 64, 64);
      ctx.strokeStyle = look.accent ?? '#334155';
      ctx.lineWidth = 2;
      for (let i = 0; i < 64; i += 8) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, 64);
        ctx.stroke();
      }
      ctx.fillStyle = look.highlight ?? '#f59e0b';
      ctx.fillRect(0, 0, 6, 64);
      ctx.fillRect(58, 0, 6, 64);
      return c;
    }
  }
}

/**
 * Builds the texture set: fixed textures for props, tyres and the proving
 * ground, and one painted texture per themed slot from `looks`.
 */
export function createProceduralTextures(
  gl: WebGL2RenderingContext,
  looks: ThemedTextureLooks,
  mipStreamer?: TextureMipStreamer,
): ProceduralTextureSet {
  const themed = (slot: ThemedTextureSlot) => {
    const fullCanvas = paintTexture(looks[slot]);
    if (mipStreamer) {
      const coarse = downsampleForInitialMip(fullCanvas, 4);
      const tex = uploadCanvasTexture(gl, coarse, true, true);
      mipStreamer.register(slot, tex, fullCanvas, 0);
      return tex;
    }
    return uploadCanvasTexture(gl, fullCanvas, true, true);
  };

  // White 2x2 fallback
  const [wCanvas, wCtx] = makeCanvas(2);
  wCtx.fillStyle = '#ffffff';
  wCtx.fillRect(0, 0, 2, 2);
  const white = uploadCanvasTexture(gl, wCanvas, true, true);

  // Proving Ground Asphalt + Grid (the ground under the city)
  const [aCanvas, aCtx] = makeCanvas(128);
  aCtx.fillStyle = '#2d323a';
  aCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 2) {
    for (let x = 0; x < 128; x += 2) {
      const hash = ((x * 73856093) ^ (y * 19349663)) & 255;
      const v = 38 + (hash % 16);
      aCtx.fillStyle = `rgb(${v}, ${v + 3}, ${v + 8})`;
      aCtx.fillRect(x, y, 2, 2);
    }
  }
  aCtx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
  aCtx.lineWidth = 1;
  aCtx.strokeRect(0.5, 0.5, 127, 127);
  const asphaltGrid = uploadCanvasTexture(gl, aCanvas, true, true);

  // Breakable Wooden Crate
  const [cCanvas, cCtx] = makeCanvas(64);
  cCtx.fillStyle = '#b47b44';
  cCtx.fillRect(0, 0, 64, 64);
  cCtx.fillStyle = '#9c6633';
  for (let y = 8; y < 56; y += 10) {
    cCtx.fillRect(6, y, 52, 2);
  }
  cCtx.strokeStyle = '#6b4220';
  cCtx.lineWidth = 6;
  cCtx.strokeRect(3, 3, 58, 58);
  cCtx.beginPath();
  cCtx.moveTo(6, 6);
  cCtx.lineTo(58, 58);
  cCtx.moveTo(58, 6);
  cCtx.lineTo(6, 58);
  cCtx.lineWidth = 5;
  cCtx.stroke();
  const crateWood = uploadCanvasTexture(gl, cCanvas, true, true);

  // Hazard Barrel
  const [bCanvas, bCtx] = makeCanvas(64);
  bCtx.fillStyle = '#dc2626';
  bCtx.fillRect(0, 0, 64, 64);
  bCtx.fillStyle = '#f8fafc';
  bCtx.fillRect(0, 22, 64, 20);
  bCtx.fillStyle = '#991b1b';
  bCtx.fillRect(0, 0, 64, 6);
  bCtx.fillRect(0, 58, 64, 6);
  const barrelStripe = uploadCanvasTexture(gl, bCanvas, true, true);

  // Tire Tread
  const [tCanvas, tCtx] = makeCanvas(64);
  tCtx.fillStyle = '#18181b';
  tCtx.fillRect(0, 0, 64, 64);
  tCtx.fillStyle = '#27272a';
  for (let y = 0; y < 64; y += 8) {
    tCtx.fillRect(0, y, 64, 3);
  }
  const tireTread = uploadCanvasTexture(gl, tCanvas, true, true);

  // Fire Hydrant Red
  const [hCanvas, hCtx] = makeCanvas(32);
  hCtx.fillStyle = '#dc2626';
  hCtx.fillRect(0, 0, 32, 32);
  hCtx.fillStyle = '#e2e8f0';
  hCtx.fillRect(0, 4, 32, 4);
  hCtx.fillRect(0, 22, 32, 4);
  const hydrantRed = uploadCanvasTexture(gl, hCanvas, true, true);

  // Plain weathered asphalt (no crossing yellow/white lane markings) for junction caps, pads, and local streets.
  const plainBase = rgbOf(looks.asphaltRoad.base);
  const [pCanvas, pCtx] = makeCanvas(128);
  for (let y = 0; y < 128; y += 2) {
    for (let x = 0; x < 128; x += 2) {
      const hash = ((x * 49979687) ^ (y * 67867967)) & 255;
      pCtx.fillStyle = shade(plainBase, (hash % 12) - 6);
      pCtx.fillRect(x, y, 2, 2);
    }
  }
  const asphaltPlain = uploadCanvasTexture(gl, pCanvas, true, true);

  return {
    white,
    asphaltGrid,
    asphaltRoad: themed('asphaltRoad'),
    asphaltPlain,
    asphaltOneWay: uploadCanvasTexture(gl, paintTexture(looks.asphaltRoad, true), true, true),
    sidewalkTile: themed('sidewalkTile'),
    rampHazard: themed('rampHazard'),
    crateWood,
    concreteWall: themed('concreteWall'),
    barrelStripe,
    tireTread,
    buildingBrick: themed('buildingBrick'),
    buildingGlass: themed('buildingGlass'),
    buildingLimestone: themed('buildingLimestone'),
    grassPark: themed('grassPark'),
    waterRiver: themed('waterRiver'),
    bridgeDeck: themed('bridgeDeck'),
    hydrantRed,
  };
}
