/**
 * Build-time runtime flags.
 *
 * `VITE_BACKEND=none` marks a static build with no Express/WebSocket server
 * behind it (e.g. the per-branch GitHub Pages previews). Networked features
 * that need `/ws` or `/api/storage` stay offline instead of erroring.
 */
export const BACKEND_ENABLED: boolean = import.meta.env.VITE_BACKEND !== 'none';
