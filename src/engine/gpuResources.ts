/** The slice of WebGL2 the tracker needs, so tests can pass a fake. */
export type GpuDeleter = Pick<WebGL2RenderingContext, 'deleteBuffer' | 'deleteVertexArray' | 'deleteTexture'>;

/**
 * Remembers every buffer, vertex array and texture the renderer creates so
 * they can all be freed when the world is torn down (unmount, rebuild after a
 * context restore). WebGL never frees them on its own while the context lives.
 */
export class GpuResourceTracker {
  private readonly buffers = new Set<WebGLBuffer>();
  private readonly vaos = new Set<WebGLVertexArrayObject>();
  private readonly textures = new Set<WebGLTexture>();

  constructor(private readonly gl: GpuDeleter) {}

  public buffer<T extends WebGLBuffer>(buffer: T): T {
    this.buffers.add(buffer);
    return buffer;
  }

  public vao<T extends WebGLVertexArrayObject>(vao: T): T {
    this.vaos.add(vao);
    return vao;
  }

  public texture<T extends WebGLTexture>(texture: T): T {
    this.textures.add(texture);
    return texture;
  }

  public get liveCount(): number {
    return this.buffers.size + this.vaos.size + this.textures.size;
  }

  public releaseBuffer(buffer: WebGLBuffer | null | undefined): void {
    if (!buffer || !this.buffers.delete(buffer)) return;
    this.gl.deleteBuffer(buffer);
  }

  public releaseVao(vao: WebGLVertexArrayObject | null | undefined): void {
    if (!vao || !this.vaos.delete(vao)) return;
    this.gl.deleteVertexArray(vao);
  }

  public releaseTexture(texture: WebGLTexture | null | undefined): void {
    if (!texture || !this.textures.delete(texture)) return;
    this.gl.deleteTexture(texture);
  }

  /** Delete everything tracked. Safe to call twice, and after a lost context (deletes are no-ops then). */
  public disposeAll(): void {
    for (const vao of this.vaos) this.gl.deleteVertexArray(vao);
    for (const buffer of this.buffers) this.gl.deleteBuffer(buffer);
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    this.vaos.clear();
    this.buffers.clear();
    this.textures.clear();
  }
}
