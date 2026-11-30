export type TextureHandle = WebGLTexture;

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

  // Subtle horizontal floor bands
  ctx.fillStyle = frame;
  for (let y = 0; y < 64; y += 16) {
    ctx.fillRect(0, y, 64, 2);
  }

  // 4x4 window grid per tile
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const h = ((row * 31 + col * 17 + seed) * 1103515245) & 255;
      ctx.fillStyle = frame;
      ctx.fillRect(col * 16 + 2, row * 16 + 3, 12, 11);
      ctx.fillStyle = h > 195 ? winLit : winDark;
      ctx.fillRect(col * 16 + 3, row * 16 + 4, 10, 9);
    }
  }
  return c;
}

export function createProceduralTextures(gl: WebGL2RenderingContext): ProceduralTextureSet {
  // 1. White 2x2 fallback
  const [wCanvas, wCtx] = makeCanvas(2);
  wCtx.fillStyle = '#ffffff';
  wCtx.fillRect(0, 0, 2, 2);
  const white = uploadCanvasTexture(gl, wCanvas, true, true);

  // 2. Proving Ground Asphalt + Grid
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

  // 3. City Avenue Asphalt with crisp 1999 dashed lane markings
  const [rCanvas, rCtx] = makeCanvas(128);
  rCtx.fillStyle = '#2a2e35';
  rCtx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 2) {
    for (let x = 0; x < 128; x += 2) {
      const hash = ((x * 49979687) ^ (y * 67867967)) & 255;
      const v = 36 + (hash % 14);
      rCtx.fillStyle = `rgb(${v}, ${v + 2}, ${v + 6})`;
      rCtx.fillRect(x, y, 2, 2);
    }
  }
  // Double amber center stripe
  rCtx.fillStyle = '#eab308';
  rCtx.fillRect(61, 0, 2, 128);
  rCtx.fillRect(65, 0, 2, 128);
  // Crisp white shoulder lines
  rCtx.fillStyle = '#cbd5e1';
  rCtx.fillRect(4, 0, 2, 128);
  rCtx.fillRect(122, 0, 2, 128);
  const asphaltRoad = uploadCanvasTexture(gl, rCanvas, true, true);

  // 4. Concrete City Sidewalk Pavers
  const [sCanvas, sCtx] = makeCanvas(64);
  sCtx.fillStyle = '#9ca3af';
  sCtx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 4) {
    for (let x = 0; x < 64; x += 4) {
      const n = ((x * 23 + y * 57) % 14) - 7;
      const g = 152 + n;
      sCtx.fillStyle = `rgb(${g}, ${g + 2}, ${g + 4})`;
      sCtx.fillRect(x, y, 4, 4);
    }
  }
  sCtx.strokeStyle = '#6b7280';
  sCtx.lineWidth = 2;
  sCtx.strokeRect(1, 1, 62, 62);
  sCtx.beginPath();
  sCtx.moveTo(32, 0);
  sCtx.lineTo(32, 64);
  sCtx.moveTo(0, 32);
  sCtx.lineTo(64, 32);
  sCtx.lineWidth = 1;
  sCtx.stroke();
  const sidewalkTile = uploadCanvasTexture(gl, sCanvas, true, true);

  // 5. Stunt Ramp Hazard Stripes
  const [rmpCanvas, rmpCtx] = makeCanvas(64);
  rmpCtx.fillStyle = '#d97706';
  rmpCtx.fillRect(0, 0, 64, 64);
  rmpCtx.fillStyle = '#1e293b';
  for (let i = -64; i < 128; i += 32) {
    rmpCtx.beginPath();
    rmpCtx.moveTo(i, 0);
    rmpCtx.lineTo(i + 16, 0);
    rmpCtx.lineTo(i + 80, 64);
    rmpCtx.lineTo(i + 64, 64);
    rmpCtx.closePath();
    rmpCtx.fill();
  }
  rmpCtx.strokeStyle = '#fbbf24';
  rmpCtx.lineWidth = 4;
  rmpCtx.strokeRect(2, 2, 60, 60);
  const rampHazard = uploadCanvasTexture(gl, rmpCanvas, true, true);

  // 6. Breakable Wooden Crate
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

  // 7. Concrete Barrier / Curb
  const [cwCanvas, cwCtx] = makeCanvas(64);
  cwCtx.fillStyle = '#64748b';
  cwCtx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 4) {
    for (let x = 0; x < 64; x += 4) {
      const n = ((x * 37 + y * 91) % 16) - 8;
      const c = 98 + n;
      cwCtx.fillStyle = `rgb(${c}, ${c + 8}, ${c + 18})`;
      cwCtx.fillRect(x, y, 4, 4);
    }
  }
  cwCtx.fillStyle = '#ef4444';
  cwCtx.fillRect(0, 50, 64, 7);
  cwCtx.fillStyle = '#f8fafc';
  cwCtx.fillRect(0, 57, 64, 7);
  const concreteWall = uploadCanvasTexture(gl, cwCanvas, true, true);

  // 8. Hazard Barrel
  const [bCanvas, bCtx] = makeCanvas(64);
  bCtx.fillStyle = '#dc2626';
  bCtx.fillRect(0, 0, 64, 64);
  bCtx.fillStyle = '#f8fafc';
  bCtx.fillRect(0, 22, 64, 20);
  bCtx.fillStyle = '#991b1b';
  bCtx.fillRect(0, 0, 64, 6);
  bCtx.fillRect(0, 58, 64, 6);
  const barrelStripe = uploadCanvasTexture(gl, bCanvas, true, true);

  // 9. Tire Tread
  const [tCanvas, tCtx] = makeCanvas(64);
  tCtx.fillStyle = '#18181b';
  tCtx.fillRect(0, 0, 64, 64);
  tCtx.fillStyle = '#27272a';
  for (let y = 0; y < 64; y += 8) {
    tCtx.fillRect(0, y, 64, 3);
  }
  const tireTread = uploadCanvasTexture(gl, tCanvas, true, true);

  // 10. Midtown City Building Facades (1999 Chicago/Metro Style)
  const buildingBrick = uploadCanvasTexture(
    gl,
    createWindowFacade('#8c4636', '#59291e', '#1e293b', '#fef08a', 7),
    true,
    true,
  );
  const buildingGlass = uploadCanvasTexture(
    gl,
    createWindowFacade('#3b5b7a', '#1e293b', '#1d4ed8', '#bae6fd', 19),
    true,
    true,
  );
  const buildingLimestone = uploadCanvasTexture(
    gl,
    createWindowFacade('#a89f91', '#78716c', '#334155', '#fde68a', 43),
    true,
    true,
  );

  // 11. Central Park Grass
  const [gCanvas, gCtx] = makeCanvas(64);
  gCtx.fillStyle = '#2e7d32';
  gCtx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 2) {
    for (let x = 0; x < 64; x += 2) {
      const h = ((x * 53 + y * 97) % 20) - 10;
      gCtx.fillStyle = `rgb(${44 + h}, ${122 + h}, ${52 + h})`;
      gCtx.fillRect(x, y, 2, 2);
    }
  }
  const grassPark = uploadCanvasTexture(gl, gCanvas, true, true);

  // 12. Waterfront Harbor River Water
  const [rvCanvas, rvCtx] = makeCanvas(64);
  rvCtx.fillStyle = '#1d4ed8';
  rvCtx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 4) {
    for (let x = 0; x < 64; x += 8) {
      const wave = ((x * 13 + y * 29) % 16) > 10;
      rvCtx.fillStyle = wave ? '#38bdf8' : '#1e40af';
      rvCtx.fillRect(x, y, 6, 2);
    }
  }
  const waterRiver = uploadCanvasTexture(gl, rvCanvas, true, true);

  // 13. Steel Drawbridge Deck
  const [bdCanvas, bdCtx] = makeCanvas(64);
  bdCtx.fillStyle = '#475569';
  bdCtx.fillRect(0, 0, 64, 64);
  bdCtx.strokeStyle = '#334155';
  bdCtx.lineWidth = 2;
  for (let i = 0; i < 64; i += 8) {
    bdCtx.beginPath();
    bdCtx.moveTo(i, 0);
    bdCtx.lineTo(i, 64);
    bdCtx.stroke();
  }
  bdCtx.fillStyle = '#f59e0b';
  bdCtx.fillRect(0, 0, 6, 64);
  bdCtx.fillRect(58, 0, 6, 64);
  const bridgeDeck = uploadCanvasTexture(gl, bdCanvas, true, true);

  // 14. Fire Hydrant Red
  const [hCanvas, hCtx] = makeCanvas(32);
  hCtx.fillStyle = '#dc2626';
  hCtx.fillRect(0, 0, 32, 32);
  hCtx.fillStyle = '#e2e8f0';
  hCtx.fillRect(0, 4, 32, 4);
  hCtx.fillRect(0, 22, 32, 4);
  const hydrantRed = uploadCanvasTexture(gl, hCanvas, true, true);

  return {
    white,
    asphaltGrid,
    asphaltRoad,
    sidewalkTile,
    rampHazard,
    crateWood,
    concreteWall,
    barrelStripe,
    tireTread,
    buildingBrick,
    buildingGlass,
    buildingLimestone,
    grassPark,
    waterRiver,
    bridgeDeck,
    hydrantRed,
  };
}
