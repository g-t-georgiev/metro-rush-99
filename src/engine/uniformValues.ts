import type { SceneUniforms } from './sceneShader';

/*
 * Uniforms that remember what they hold. A program keeps the values of its
 * uniforms from draw to draw and from frame to frame, and most items want what
 * the one before had, so only a change is sent. Whoever holds one of these must
 * be the only one to set that uniform.
 */

export class FloatUniform {
  private held = NaN;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly at: WebGLUniformLocation | null) {}

  public set(value: number): void {
    if (value === this.held) return;
    this.held = value;
    this.gl.uniform1f(this.at, value);
  }
}

export class IntUniform {
  private held = NaN;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly at: WebGLUniformLocation | null) {}

  public set(value: number): void {
    if (value === this.held) return;
    this.held = value;
    this.gl.uniform1i(this.at, value);
  }
}

export class Vec4Uniform {
  private readonly held = [NaN, NaN, NaN, NaN];

  constructor(private readonly gl: WebGL2RenderingContext, private readonly at: WebGLUniformLocation | null) {}

  public set(v: ArrayLike<number>): void {
    const { held } = this;
    if (v[0] === held[0] && v[1] === held[1] && v[2] === held[2] && v[3] === held[3]) return;
    for (let i = 0; i < 4; i++) held[i] = v[i];
    this.gl.uniform4f(this.at, v[0], v[1], v[2], v[3]);
  }
}

/** The uniforms of one scene program that an item can set for itself. */
export class ItemUniforms {
  public readonly tint: Vec4Uniform;
  public readonly deform: Vec4Uniform;
  public readonly materialKind: IntUniform;
  public readonly reflectStrength: FloatUniform;
  public readonly windowGlow: FloatUniform;
  public readonly emissive: FloatUniform;
  public readonly brakeHeat: FloatUniform;
  public readonly mudGrime: FloatUniform;
  public readonly puddleDepth: FloatUniform;
  public readonly lodFade: FloatUniform;
  public readonly glassTint: FloatUniform;
  public readonly roughness: FloatUniform;
  public readonly metallic: FloatUniform;
  public readonly clearcoat: FloatUniform;
  public readonly braking: FloatUniform;
  public readonly headlightsOn: FloatUniform;
  public readonly signalState: FloatUniform;
  public readonly beacon: FloatUniform;

  constructor(gl: WebGL2RenderingContext, u: SceneUniforms) {
    this.tint = new Vec4Uniform(gl, u.uTint);
    this.deform = new Vec4Uniform(gl, u.uDeform);
    this.materialKind = new IntUniform(gl, u.uMaterialKind);
    this.reflectStrength = new FloatUniform(gl, u.uReflectStrength);
    this.windowGlow = new FloatUniform(gl, u.uWindowGlow);
    this.emissive = new FloatUniform(gl, u.uEmissive);
    this.brakeHeat = new FloatUniform(gl, u.uBrakeHeat);
    this.mudGrime = new FloatUniform(gl, u.uMudGrime);
    this.puddleDepth = new FloatUniform(gl, u.uPuddleDepth);
    this.lodFade = new FloatUniform(gl, u.uLodFade);
    this.glassTint = new FloatUniform(gl, u.uGlassTint);
    this.roughness = new FloatUniform(gl, u.uRoughness);
    this.metallic = new FloatUniform(gl, u.uMetallic);
    this.clearcoat = new FloatUniform(gl, u.uClearcoat);
    this.braking = new FloatUniform(gl, u.uBraking);
    this.headlightsOn = new FloatUniform(gl, u.uHeadlightsOn);
    this.signalState = new FloatUniform(gl, u.uSignalState);
    this.beacon = new FloatUniform(gl, u.uBeacon);
  }
}
