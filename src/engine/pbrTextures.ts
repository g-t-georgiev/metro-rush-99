import { SurfaceMaterialID } from '@metro/content';
import { paintTexture, TextureLook } from './textures';

/**
 * Standard PBR texture channel set (Adobe Substance 3D / Photoshop workflow equivalent):
 * - albedo: base color + alpha
 * - normal: tangent-space normal map encoded as RGB
 * - orm: packed Occlusion (R), Roughness (G), Metallic (B)
 * - clearcoatMask: clearcoat & wear mask (R=clearcoat, G=wear/grime, B=flake noise)
 */
export interface PbrTextureSet {
  albedo: HTMLCanvasElement;
  normal: HTMLCanvasElement;
  orm: HTMLCanvasElement;
  clearcoatMask: HTMLCanvasElement;
}

export interface PbrGpuTextures {
  albedo: WebGLTexture;
  normal: WebGLTexture;
  orm: WebGLTexture;
  clearcoatMask: WebGLTexture;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable');
  return [c, ctx];
}

function lumaAt(data: Uint8ClampedArray, w: number, h: number, x: number, y: number): number {
  const wx = ((x % w) + w) % w;
  const wy = ((y % h) + h) % h;
  const idx = (wy * w + wx) * 4;
  return (data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114) / 255;
}

/**
 * Converts an albedo canvas into paired Normal + ORM + Clearcoat/Wear maps using
 * a wrapping Sobel filter for seamless tiled tangent normals.
 */
export function derivePbrMapsFromAlbedo(
  albedo: HTMLCanvasElement,
  baseRoughness = 0.72,
  baseMetallic = 0.05,
  normalStrength = 2.4,
): PbrTextureSet {
  const w = albedo.width;
  const h = albedo.height;
  const aCtx = albedo.getContext('2d');
  if (!aCtx) throw new Error('2D canvas context unavailable');
  const src = aCtx.getImageData(0, 0, w, h).data;

  const [normal, nCtx] = makeCanvas(w);
  const nImg = nCtx.createImageData(w, h);
  const [orm, ormCtx] = makeCanvas(w);
  const ormImg = ormCtx.createImageData(w, h);
  const [clearcoatMask, ccCtx] = makeCanvas(w);
  const ccImg = ccCtx.createImageData(w, h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const tl = lumaAt(src, w, h, x - 1, y - 1);
      const t = lumaAt(src, w, h, x, y - 1);
      const tr = lumaAt(src, w, h, x + 1, y - 1);
      const l = lumaAt(src, w, h, x - 1, y);
      const c = lumaAt(src, w, h, x, y);
      const r = lumaAt(src, w, h, x + 1, y);
      const bl = lumaAt(src, w, h, x - 1, y + 1);
      const b = lumaAt(src, w, h, x, y + 1);
      const br = lumaAt(src, w, h, x + 1, y + 1);

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const nx = -dx * normalStrength;
      const ny = -dy * normalStrength;
      const nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);

      nImg.data[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      const ao = Math.max(0.45, Math.min(1, 0.78 + c * 0.28));
      const rough = Math.max(0.08, Math.min(1, baseRoughness + (0.5 - c) * 0.16));
      const metal = Math.max(0, Math.min(1, baseMetallic));

      ormImg.data[idx] = Math.round(ao * 255);
      ormImg.data[idx + 1] = Math.round(rough * 255);
      ormImg.data[idx + 2] = Math.round(metal * 255);
      ormImg.data[idx + 3] = 255;

      const hash = ((x * 73856093) ^ (y * 19349663)) & 255;
      ccImg.data[idx] = Math.round(Math.max(0, 1 - baseRoughness) * 255);
      ccImg.data[idx + 1] = Math.round((1 - ao) * 255);
      ccImg.data[idx + 2] = hash;
      ccImg.data[idx + 3] = 255;
    }
  }

  nCtx.putImageData(nImg, 0, 0);
  ormCtx.putImageData(ormImg, 0, 0);
  ccCtx.putImageData(ccImg, 0, 0);
  return { albedo, normal, orm, clearcoatMask };
}

/** Paints a full PBR channel pack for a `TextureLook`. */
export function buildPbrTexturesForLook(look: TextureLook): PbrTextureSet {
  const albedo = paintTexture(look);
  const rough =
    look.generator === 'water'
      ? 0.12
      : look.generator === 'steel-deck'
        ? 0.42
        : look.generator === 'road'
          ? 0.68
          : look.generator === 'grass'
            ? 0.88
            : 0.74;
  const metal = look.generator === 'steel-deck' ? 0.82 : look.generator === 'facade' ? 0.28 : 0.02;
  return derivePbrMapsFromAlbedo(albedo, rough, metal, look.generator === 'water' ? 1.1 : 2.6);
}

/** Paints a Substance-equivalent PBR surface material swatch for any `SurfaceMaterialID`. */
export function paintPbrSurfaceSwatch(surfaceId: SurfaceMaterialID): PbrTextureSet {
  const lookBySurface: Record<SurfaceMaterialID, TextureLook> = {
    dry_asphalt: { generator: 'road', base: '#2b303b', accent: '#eab308', highlight: '#cbd5e1' },
    wet_tarmac: { generator: 'road', base: '#1a202c', accent: '#facc15', highlight: '#94a3b8' },
    gravel: { generator: 'paving', base: '#78716c', accent: '#57534e' },
    sand: { generator: 'grass', base: '#d6b680' },
    grass: { generator: 'grass', base: '#3f7d3a' },
    rumble_strip: { generator: 'hazard', base: '#dc2626', accent: '#f8fafc', highlight: '#b91c1c' },
    metal_guardrail: { generator: 'steel-deck', base: '#94a3b8', accent: '#64748b', highlight: '#e2e8f0' },
    concrete: { generator: 'concrete', base: '#8c94a0', accent: '#64748b', highlight: '#cbd5e1' },
    water: { generator: 'water', base: '#1e6091', accent: '#38bdf8', detail: '#0c4a6e' },
  };
  const pack = buildPbrTexturesForLook(lookBySurface[surfaceId]);
  if (surfaceId === 'wet_tarmac') {
    return derivePbrMapsFromAlbedo(pack.albedo, 0.22, 0.08, 1.5);
  }
  return pack;
}

function uploadChannel(gl: WebGL2RenderingContext, canvas: HTMLCanvasElement): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create PBR WebGL2 texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/** Uploads a complete 4-map PBR texture pack into GPU VRAM. */
export function uploadPbrTexturePack(gl: WebGL2RenderingContext, pack: PbrTextureSet): PbrGpuTextures {
  return {
    albedo: uploadChannel(gl, pack.albedo),
    normal: uploadChannel(gl, pack.normal),
    orm: uploadChannel(gl, pack.orm),
    clearcoatMask: uploadChannel(gl, pack.clearcoatMask),
  };
}
