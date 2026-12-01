import {
  createFrustum,
  degToRad,
  extractFrustumPlanes,
  Frustum,
  mat4,
  Mat4,
  quat,
  Quat,
  vec3,
  Vec3,
} from './math';

export class TransformNode {
  public readonly position: Vec3 = vec3.create(0, 0, 0);
  public readonly rotation: Quat = quat.identity();
  public readonly scale: Vec3 = vec3.create(1, 1, 1);

  public readonly localMatrix: Mat4 = mat4.create();
  public readonly worldMatrix: Mat4 = mat4.create();

  public parent: TransformNode | null = null;
  public readonly children: TransformNode[] = [];

  public addChild(child: TransformNode): void {
    if (child.parent === this) return;
    child.parent = this;
    this.children.push(child);
  }

  public updateWorldMatrix(parentWorld?: Mat4): void {
    mat4.fromPositionQuatScale(this.localMatrix, this.position, this.rotation, this.scale);
    if (parentWorld) {
      mat4.multiply(this.worldMatrix, parentWorld, this.localMatrix);
    } else {
      mat4.copy(this.worldMatrix, this.localMatrix);
    }

    for (let i = 0; i < this.children.length; i++) {
      this.children[i].updateWorldMatrix(this.worldMatrix);
    }
  }
}

export class Camera {
  public readonly position: Vec3 = vec3.create(0, 5, 12);
  public readonly target: Vec3 = vec3.create(0, 1, 0);
  public readonly up: Vec3 = vec3.create(0, 1, 0);

  public fovDeg = 62;
  public near = 0.25;
  public far = 340;
  public aspect = 16 / 9;
  /** Swap left and right, like looking in a mirror (renderers must flip their front-face winding). */
  public mirrored = false;

  public readonly viewMatrix: Mat4 = mat4.create();
  public readonly projMatrix: Mat4 = mat4.create();
  public readonly viewProjMatrix: Mat4 = mat4.create();
  public readonly frustum: Frustum = createFrustum();

  public updateMatrices(): void {
    mat4.lookAt(this.viewMatrix, this.position, this.target, this.up);
    mat4.perspective(this.projMatrix, degToRad(this.fovDeg), this.aspect, this.near, this.far);
    if (this.mirrored) this.projMatrix[0] = -this.projMatrix[0];
    mat4.multiply(this.viewProjMatrix, this.projMatrix, this.viewMatrix);
    extractFrustumPlanes(this.frustum, this.viewProjMatrix);
  }
}
