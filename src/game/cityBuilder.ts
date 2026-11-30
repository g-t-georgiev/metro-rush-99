import { mat4, Mat4, quat, vec3 } from '../engine/math';
import {
  createBoxMesh,
  createCylinderMesh,
  createPlaneMesh,
  createRampMesh,
} from '../engine/mesh';
import {
  createRampCollider,
  DynamicPropBody,
  SpatialHashGrid,
  StaticCollider,
  StaticRampCollider,
} from '../engine/physics';
import { GPUMesh, InstancedMeshBatch, RenderItem, WebGL2Renderer } from '../engine/renderer';
import { ProceduralTextureSet } from '../engine/textures';

export interface CityBlockRect {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  kind: 'building' | 'park' | 'water' | 'bridge' | 'deck' | 'plaza';
  color: string;
}

export interface CityMapLayout {
  halfExtent: number;
  avenuesX: number[];
  streetsZ: number[];
  blocks: CityBlockRect[];
}

export interface DrawbridgeLeaf {
  renderItem: RenderItem;
  collider: StaticRampCollider;
  pivotX: number;
  pivotZ: number;
  length: number;
  width: number;
  yaw: number;
}

export interface CityWorld {
  halfExtent: number;
  spatialGrid: SpatialHashGrid;
  staticColliders: StaticCollider[];
  staticRenderItems: RenderItem[];
  props: DynamicPropBody[];
  crateBatch: InstancedMeshBatch;
  barrelBatch: InstancedMeshBatch;
  poleBatch: InstancedMeshBatch;
  hydrantBatch: InstancedMeshBatch;
  mapLayout: CityMapLayout;
  drawbridgeAngleRad: number;
  drawbridgeOpenRatio: number;
  updateDynamicWorld: (elapsedTime: number) => void;
  updatePropInstances: (alpha: number) => void;
  resetProps: () => void;
}

interface PropSeed {
  x: number;
  y: number;
  z: number;
  kind: 'crate' | 'barrel' | 'pole' | 'hydrant';
}

function makeTransform(x: number, y: number, z: number, yawRad = 0): Mat4 {
  const m = mat4.create();
  const q = quat.identity();
  if (yawRad !== 0) quat.fromEulerYXZ(q, yawRad, 0, 0);
  mat4.fromPositionQuatScale(m, { x, y, z }, q, { x: 1, y: 1, z: 1 });
  return m;
}

export function createMidtownCity(
  renderer: WebGL2Renderer,
  textures: ProceduralTextureSet,
): CityWorld {
  const halfExtent = 320; // 640m x 640m open-world Midtown sandbox
  const staticColliders: StaticCollider[] = [];
  const staticRenderItems: RenderItem[] = [];
  const mapBlocks: CityBlockRect[] = [];

  // 1. Base Asphalt Ground Plane (640m x 640m)
  const floorMesh = renderer.uploadMesh(createPlaneMesh(640, 640, 64, 64, [0.92, 0.94, 0.96]));
  staticRenderItems.push({
    mesh: floorMesh,
    texture: textures.asphaltGrid,
    worldMatrix: makeTransform(0, 0, 0),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: 0, y: 0, z: 0 },
    boundingScale: 2.0,
  });

  // 2. Major City Avenues & Cross Streets (textured strips slightly above base y=0.02)
  const avenuesX = [-210, -120, -30, 60, 148, 260];
  const streetsZ = [-210, -120, -30, 60, 150, 240];

  const nsRoadMesh = renderer.uploadMesh(createPlaneMesh(20, 620, 1, 32, [1, 1, 1]));
  for (const ax of avenuesX) {
    staticRenderItems.push({
      mesh: nsRoadMesh,
      texture: textures.asphaltRoad,
      worldMatrix: makeTransform(ax, 0.02, 0, 0),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: ax, y: 0, z: 0 },
      boundingScale: 1.5,
    });
  }

  const ewRoadMesh = renderer.uploadMesh(createPlaneMesh(20, 620, 1, 32, [1, 1, 1]));
  for (const sz of streetsZ) {
    staticRenderItems.push({
      mesh: ewRoadMesh,
      texture: textures.asphaltRoad,
      worldMatrix: makeTransform(0, 0.025, sz, Math.PI * 0.5),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: 0, y: 0, z: sz },
      boundingScale: 1.5,
    });
  }

  // 3. Harbor River (North-South channel x = 166..218)
  const riverX = 192;
  const riverW = 52;
  const riverMesh = renderer.uploadMesh(createPlaneMesh(riverW, 640, 4, 48, [1, 1, 1]));
  staticRenderItems.push({
    mesh: riverMesh,
    texture: textures.waterRiver,
    worldMatrix: makeTransform(riverX, 0.04, 0),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX, y: 0, z: 0 },
    boundingScale: 1.6,
  });
  mapBlocks.push({
    x: riverX,
    z: 0,
    w: riverW,
    d: 640,
    h: 0,
    kind: 'water',
    color: '#1d4ed8',
  });

  // 4. Perimeter Harbor & Highway Retaining Walls
  const wallH = 6.5;
  const wallT = 4;
  const wallNS = renderer.uploadMesh(createBoxMesh(644, wallH, wallT, [0.9, 0.92, 0.95], 36));
  const wallEW = renderer.uploadMesh(createBoxMesh(wallT, wallH, 644, [0.9, 0.92, 0.95], 36));
  const addBoundary = (mesh: GPUMesh, x: number, z: number): void => {
    staticRenderItems.push({
      mesh,
      texture: textures.concreteWall,
      worldMatrix: makeTransform(x, wallH * 0.5, z),
      tint: [1, 1, 1, 1],
      boundingCenter: { x, y: wallH * 0.5, z },
      boundingScale: 1.5,
    });
  };
  addBoundary(wallNS, 0, -halfExtent - wallT * 0.5);
  addBoundary(wallNS, 0, halfExtent + wallT * 0.5);
  addBoundary(wallEW, -halfExtent - wallT * 0.5, 0);
  addBoundary(wallEW, halfExtent + wallT * 0.5, 0);

  // Helper: Add Sidewalk Base + Skyscraper / Building
  const addSidewalk = (cx: number, cz: number, w: number, d: number): void => {
    const mesh = renderer.uploadMesh(createPlaneMesh(w, d, Math.round(w / 6), Math.round(d / 6), [1, 1, 1]));
    staticRenderItems.push({
      mesh,
      texture: textures.sidewalkTile,
      worldMatrix: makeTransform(cx, 0.035, cz),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: cx, y: 0, z: cz },
      boundingScale: 1.2,
    });
  };

  const addBuilding = (
    cx: number,
    cz: number,
    w: number,
    h: number,
    d: number,
    style: 'glass' | 'brick' | 'limestone',
    tint: [number, number, number, number] = [1, 1, 1, 1],
  ): void => {
    const tex =
      style === 'glass'
        ? textures.buildingGlass
        : style === 'brick'
          ? textures.buildingBrick
          : textures.buildingLimestone;
    const uvScale = Math.max(2, Math.round(Math.max(w, h) / 10));
    const mesh = renderer.uploadMesh(createBoxMesh(w, h, d, [1, 1, 1], uvScale));
    staticRenderItems.push({
      mesh,
      texture: tex,
      worldMatrix: makeTransform(cx, h * 0.5, cz),
      tint,
      boundingCenter: { x: cx, y: h * 0.5, z: cz },
      boundingScale: 1.15,
    });
    staticColliders.push({
      kind: 'box',
      min: { x: cx - w * 0.5, y: 0, z: cz - d * 0.5 },
      max: { x: cx + w * 0.5, y: h, z: cz + d * 0.5 },
    });
    mapBlocks.push({
      x: cx,
      z: cz,
      w,
      d,
      h,
      kind: 'building',
      color: style === 'glass' ? '#475569' : style === 'brick' ? '#7c3f2f' : '#8b8378',
    });
  };

  const addRamp = (
    cx: number,
    baseY: number,
    cz: number,
    w: number,
    h: number,
    l: number,
    yawRad = 0,
    tex: WebGLTexture = textures.rampHazard,
  ): StaticRampCollider => {
    const mesh = renderer.uploadMesh(createRampMesh(w, h, l, [1, 1, 1]));
    staticRenderItems.push({
      mesh,
      texture: tex,
      worldMatrix: makeTransform(cx, baseY, cz, yawRad),
      tint: [1, 1, 1, 1],
      boundingCenter: { x: cx, y: baseY + h * 0.5, z: cz },
      boundingScale: 1.15,
    });
    const col = createRampCollider(cx, baseY, cz, w, h, l, yawRad);
    staticColliders.push(col);
    return col;
  };

  // 5. Downtown Skyscraper Blocks (West & North-West with drive-through alleys!)
  const downtownBlocks: Array<[number, number]> = [
    [-165, -165],
    [-75, -165],
    [-165, -75],
    [-75, -75],
    [15, -165],
    [105, -165],
    [15, -75],
    [105, -75],
    [-260, -165],
    [-260, -75],
    [-260, 15],
    [-165, 15],
    [-75, 15],
  ];

  downtownBlocks.forEach(([bx, bz], idx) => {
    addSidewalk(bx, bz, 64, 64);
    // Split each block into 2 towers separated by a drive-through alley!
    const h1 = 22 + ((idx * 13) % 34);
    const h2 = 16 + ((idx * 19) % 28);
    const styles: Array<'glass' | 'brick' | 'limestone'> = ['glass', 'limestone', 'brick'];
    const s1 = styles[idx % 3];
    const s2 = styles[(idx + 1) % 3];
    if (idx % 2 === 0) {
      addBuilding(bx - 16, bz - 10, 24, h1, 36, s1);
      addBuilding(bx + 16, bz + 10, 24, h2, 36, s2);
    } else {
      addBuilding(bx - 10, bz - 16, 36, h1, 24, s1);
      addBuilding(bx + 10, bz + 16, 36, h2, 24, s2);
    }
  });

  // 6. Central City Park (x = -12..130, z = -12..132) — wide open grass shortcut + fountain + ramps
  const parkCx = 58;
  const parkCz = 60;
  const parkW = 136;
  const parkD = 136;
  const parkMesh = renderer.uploadMesh(createPlaneMesh(parkW, parkD, 14, 14, [1, 1, 1]));
  staticRenderItems.push({
    mesh: parkMesh,
    texture: textures.grassPark,
    worldMatrix: makeTransform(parkCx, 0.03, parkCz),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: parkCx, y: 0, z: parkCz },
    boundingScale: 1.4,
  });
  mapBlocks.push({
    x: parkCx,
    z: parkCz,
    w: parkW,
    d: parkD,
    h: 0,
    kind: 'park',
    color: '#2e7d32',
  });

  // Central Park Monument Fountain + Dual Park Jump Ramps
  const fountainMesh = renderer.uploadMesh(createCylinderMesh(6.5, 7.5, 1.4, 14, [0.85, 0.87, 0.9]));
  staticRenderItems.push({
    mesh: fountainMesh,
    texture: textures.sidewalkTile,
    worldMatrix: makeTransform(parkCx, 0.7, parkCz),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: parkCx, y: 0.7, z: parkCz },
    boundingScale: 1.2,
  });
  staticColliders.push({
    kind: 'box',
    min: { x: parkCx - 6.8, y: 0, z: parkCz - 6.8 },
    max: { x: parkCx + 6.8, y: 1.4, z: parkCz + 6.8 },
  });
  addRamp(parkCx - 24, 0, parkCz + 22, 11, 2.8, 13, 0);
  addRamp(parkCx + 24, 0, parkCz - 22, 11, 2.8, 13, Math.PI);

  // 7. Civic Stadium / Stunt Plaza (South-West x = -165..-75, z = 110..200)
  addSidewalk(-120, 150, 130, 110);
  mapBlocks.push({
    x: -120,
    z: 150,
    w: 130,
    d: 110,
    h: 0,
    kind: 'plaza',
    color: '#64748b',
  });
  addBuilding(-165, 195, 36, 18, 28, 'limestone');
  addBuilding(-75, 195, 36, 18, 28, 'limestone');
  // Elevated Civic Stunt Deck + Ramps
  const deckMesh = renderer.uploadMesh(createBoxMesh(28, 3.0, 28, [1, 1, 1], 4));
  staticRenderItems.push({
    mesh: deckMesh,
    texture: textures.concreteWall,
    worldMatrix: makeTransform(-120, 1.5, 150),
    tint: [0.9, 0.92, 0.96, 1],
    boundingCenter: { x: -120, y: 1.5, z: 150 },
    boundingScale: 1.2,
  });
  staticColliders.push({
    kind: 'box',
    min: { x: -134, y: 0, z: 136 },
    max: { x: -106, y: 3.0, z: 164 },
  });
  addRamp(-120, 0, 172, 12, 3.0, 16, 0);
  addRamp(-120, 0, 128, 12, 3.0, 16, Math.PI);

  // South-Central Mid-Rise Blocks
  addSidewalk(15, 195, 64, 58);
  addBuilding(15, 195, 44, 19, 38, 'brick');
  addSidewalk(105, 195, 64, 58);
  addBuilding(105, 195, 44, 24, 38, 'glass');

  // 8. Harbor Pier District (East of River x = 230..305)
  const harborBlocks: Array<[number, number, number, 'brick' | 'limestone' | 'glass']> = [
    [265, -185, 14, 'brick'],
    [265, -65, 12, 'limestone'],
    [265, 135, 16, 'brick'],
    [265, 220, 22, 'glass'],
  ];
  for (const [hx, hz, hh, style] of harborBlocks) {
    addSidewalk(hx + 18, hz, 48, 52);
    addBuilding(hx + 22, hz, 34, hh, 38, style);
  }

  // 9. Twin River Crossings:
  // (A) Fixed North Steel Bridge at z = -120 (always flat & driveable)
  const fixedBridgeMesh = renderer.uploadMesh(createBoxMesh(58, 0.6, 20, [1, 1, 1], 4));
  staticRenderItems.push({
    mesh: fixedBridgeMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX, 0.3, -120),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX, y: 0.3, z: -120 },
    boundingScale: 1.2,
  });
  staticColliders.push({
    kind: 'box',
    min: { x: riverX - 29, y: -0.2, z: -130 },
    max: { x: riverX + 29, y: 0.6, z: -110 },
  });
  mapBlocks.push({
    x: riverX,
    z: -120,
    w: 58,
    d: 20,
    h: 0,
    kind: 'bridge',
    color: '#cbd5e1',
  });

  // (B) Animated Waterfront Drawbridge at z = 60 (Two hinged leaves over the river!)
  const leafLength = 26;
  const leafWidth = 20;
  // Create leaf geometry with pivot at local z = +leafLength/2 so rotating around X/Z lifts cleanly!
  // We'll build a centered box and transform its worldMatrix around the hinge pivot each frame,
  // and update its paired StaticRampCollider height dynamically!
  const leafMesh = renderer.uploadMesh(createBoxMesh(leafLength, 0.65, leafWidth, [1, 1, 1], 3));

  const westLeafItem: RenderItem = {
    mesh: leafMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX - 13, 0.35, 60),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX - 13, y: 2, z: 60 },
    boundingScale: 1.4,
  };
  const eastLeafItem: RenderItem = {
    mesh: leafMesh,
    texture: textures.bridgeDeck,
    worldMatrix: makeTransform(riverX + 13, 0.35, 60),
    tint: [1, 1, 1, 1],
    boundingCenter: { x: riverX + 13, y: 2, z: 60 },
    boundingScale: 1.4,
  };
  staticRenderItems.push(westLeafItem, eastLeafItem);

  // West leaf rises heading East (+X): yaw = -PI/2 means ramp local -Z points toward +X
  const westLeafCol = createRampCollider(riverX - 13, 0.25, 60, leafWidth, 0.25, leafLength, -Math.PI * 0.5);
  // East leaf rises heading West (-X): yaw = +PI/2 means ramp local -Z points toward -X
  const eastLeafCol = createRampCollider(riverX + 13, 0.25, 60, leafWidth, 0.25, leafLength, Math.PI * 0.5);
  staticColliders.push(westLeafCol, eastLeafCol);

  mapBlocks.push({
    x: riverX,
    z: 60,
    w: 58,
    d: 20,
    h: 0,
    kind: 'bridge',
    color: '#f59e0b',
  });

  // Build Spatial Hash Grid for all static colliders
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(staticColliders);

  // 10. Instanced Destructible City Props (Hydrants, Streetlamps, Crates, Barrels)
  const crateMesh = renderer.uploadMesh(createBoxMesh(1.3, 1.3, 1.3, [1, 1, 1], 1));
  const barrelMesh = renderer.uploadMesh(createCylinderMesh(0.52, 0.52, 1.35, 10, [1, 1, 1]));
  const poleMesh = renderer.uploadMesh(createCylinderMesh(0.14, 0.22, 4.4, 8, [0.95, 0.78, 0.16]));
  const hydrantMesh = renderer.uploadMesh(createCylinderMesh(0.28, 0.34, 1.05, 8, [1, 1, 1]));

  const propSeeds: PropSeed[] = [];

  // Fire Hydrants along downtown & park street corners
  for (const ax of [-120, -30, 60, 148, 260]) {
    for (const sz of [-120, -30, 60, 150]) {
      propSeeds.push({ x: ax + 12.5, y: 0.52, z: sz + 12.5, kind: 'hydrant' });
    }
  }

  // Streetlamps along main avenues
  for (let z = -220; z <= 220; z += 45) {
    propSeeds.push({ x: -42, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: -18, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: 148 + 12, y: 2.2, z, kind: 'pole' });
    propSeeds.push({ x: 248, y: 2.2, z, kind: 'pole' });
  }

  // Crate pyramids in Civic Plaza & Harbor Pier
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4 - r; c++) {
      propSeeds.push({
        x: -120 + (c - (3 - r) * 0.5) * 1.45,
        y: 0.65 + r * 1.32,
        z: 185,
        kind: 'crate',
      });
      propSeeds.push({
        x: 245 + (c - (3 - r) * 0.5) * 1.45,
        y: 0.65 + r * 1.32,
        z: 60,
        kind: 'crate',
      });
    }
  }

  // Hazard barrels near bridge approaches & park ramps
  for (let i = 0; i < 6; i++) {
    propSeeds.push({ x: 158, y: 0.68, z: 48 + i * 4.8, kind: 'barrel' });
    propSeeds.push({ x: 226, y: 0.68, z: 48 + i * 4.8, kind: 'barrel' });
    propSeeds.push({ x: parkCx - 24 + (i - 2.5) * 2.2, y: 0.68, z: parkCz + 32, kind: 'barrel' });
  }

  const props: DynamicPropBody[] = [];
  const populateProps = (): void => {
    props.length = 0;
    for (let i = 0; i < propSeeds.length; i++) {
      const seed = propSeeds[i];
      const halfExtents =
        seed.kind === 'crate'
          ? { x: 0.65, y: 0.65, z: 0.65 }
          : seed.kind === 'barrel'
            ? { x: 0.52, y: 0.68, z: 0.52 }
            : seed.kind === 'hydrant'
              ? { x: 0.34, y: 0.52, z: 0.34 }
              : { x: 0.22, y: 2.2, z: 0.22 };

      const mass =
        seed.kind === 'crate' ? 68 : seed.kind === 'barrel' ? 92 : seed.kind === 'hydrant' ? 48 : 55;
      const radius =
        seed.kind === 'crate' ? 0.72 : seed.kind === 'barrel' ? 0.56 : seed.kind === 'hydrant' ? 0.45 : 0.4;

      props.push({
        id: i + 1,
        kind: seed.kind,
        position: vec3.create(seed.x, seed.y, seed.z),
        prevPosition: vec3.create(seed.x, seed.y, seed.z),
        rotation: quat.identity(),
        prevRotation: quat.identity(),
        velocity: vec3.create(0, 0, 0),
        angularVelocity: vec3.create(0, 0, 0),
        halfExtents,
        radius,
        mass,
        hitOnce: false,
        tint: [1, 1, 1, 1],
      });
    }
  };
  populateProps();

  const crateBatch = renderer.createInstancedBatch(
    crateMesh,
    textures.crateWood,
    Math.max(1, propSeeds.filter((p) => p.kind === 'crate').length),
  );
  const barrelBatch = renderer.createInstancedBatch(
    barrelMesh,
    textures.barrelStripe,
    Math.max(1, propSeeds.filter((p) => p.kind === 'barrel').length),
  );
  const poleBatch = renderer.createInstancedBatch(
    poleMesh,
    textures.white,
    Math.max(1, propSeeds.filter((p) => p.kind === 'pole').length),
  );
  const hydrantBatch = renderer.createInstancedBatch(
    hydrantMesh,
    textures.hydrantRed,
    Math.max(1, propSeeds.filter((p) => p.kind === 'hydrant').length),
  );

  const tmpPos = vec3.create();
  const tmpRot = quat.identity();
  const tmpScale = vec3.create(1, 1, 1);
  const tmpMat = mat4.create();

  const updatePropInstances = (alpha: number): void => {
    let ci = 0;
    let bi = 0;
    let pi = 0;
    let hi = 0;

    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      vec3.lerp(tmpPos, p.prevPosition, p.position, alpha);
      quat.slerp(tmpRot, p.prevRotation, p.rotation, alpha);
      mat4.fromPositionQuatScale(tmpMat, tmpPos, tmpRot, tmpScale);

      if (p.kind === 'crate') renderer.setInstanceTransform(crateBatch, ci++, tmpMat, p.tint);
      else if (p.kind === 'barrel') renderer.setInstanceTransform(barrelBatch, bi++, tmpMat, p.tint);
      else if (p.kind === 'pole') renderer.setInstanceTransform(poleBatch, pi++, tmpMat, p.tint);
      else renderer.setInstanceTransform(hydrantBatch, hi++, tmpMat, p.tint);
    }

    renderer.uploadInstancedBatch(crateBatch, ci);
    renderer.uploadInstancedBatch(barrelBatch, bi);
    renderer.uploadInstancedBatch(poleBatch, pi);
    renderer.uploadInstancedBatch(hydrantBatch, hi);
  };

  updatePropInstances(1);

  const cityWorld: CityWorld = {
    halfExtent,
    spatialGrid,
    staticColliders,
    staticRenderItems,
    props,
    crateBatch,
    barrelBatch,
    poleBatch,
    hydrantBatch,
    mapLayout: {
      halfExtent,
      avenuesX,
      streetsZ,
      blocks: mapBlocks,
    },
    drawbridgeAngleRad: 0,
    drawbridgeOpenRatio: 0,
    updateDynamicWorld(elapsedTime: number): void {
      // Smooth 24-second drawbridge cycle: flat for 12s, open/ramp for 12s!
      const cycle = (elapsedTime % 24) / 24;
      let openRatio = 0;
      if (cycle > 0.42 && cycle < 0.56) {
        openRatio = (cycle - 0.42) / 0.14;
      } else if (cycle >= 0.56 && cycle <= 0.86) {
        openRatio = 1;
      } else if (cycle > 0.86) {
        openRatio = 1 - (cycle - 0.86) / 0.14;
      }
      const angle = openRatio * 0.34; // ~19.5 degrees stunt launch ramp!
      cityWorld.drawbridgeAngleRad = angle;
      cityWorld.drawbridgeOpenRatio = openRatio;

      const halfLeaf = leafLength * 0.5;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      const liftHeight = leafLength * sinA;

      // West hinge at x = riverX - 26
      const wHingeX = riverX - leafLength;
      const wCx = wHingeX + halfLeaf * cosA;
      const wCy = 0.25 + halfLeaf * sinA;
      const wq = quat.identity();
      quat.fromAxisAngle(wq, { x: 0, y: 0, z: 1 }, angle);
      mat4.fromPositionQuatScale(westLeafItem.worldMatrix, { x: wCx, y: wCy, z: 60 }, wq, { x: 1, y: 1, z: 1 });
      westLeafCol.center.x = wCx;
      westLeafCol.height = Math.max(0.25, liftHeight + 0.25);
      westLeafCol.length = leafLength * cosA;

      // East hinge at x = riverX + 26
      const eHingeX = riverX + leafLength;
      const eCx = eHingeX - halfLeaf * cosA;
      const eCy = 0.25 + halfLeaf * sinA;
      const eq = quat.identity();
      quat.fromAxisAngle(eq, { x: 0, y: 0, z: 1 }, -angle);
      mat4.fromPositionQuatScale(eastLeafItem.worldMatrix, { x: eCx, y: eCy, z: 60 }, eq, { x: 1, y: 1, z: 1 });
      eastLeafCol.center.x = eCx;
      eastLeafCol.height = Math.max(0.25, liftHeight + 0.25);
      eastLeafCol.length = leafLength * cosA;
    },
    updatePropInstances,
    resetProps: populateProps,
  };

  return cityWorld;
}
