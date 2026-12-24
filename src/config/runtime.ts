/**
 * Build-time runtime flags.
 *
 * `VITE_BACKEND=none` marks a static build with no Express/WebSocket server
 * behind it (e.g. the per-branch GitHub Pages previews). Networked features
 * that need `/ws` or `/api/storage` stay offline instead of erroring.
 */
export const BACKEND_ENABLED: boolean = import.meta.env.VITE_BACKEND !== 'none';

/**
 * The menu's test tools (theme, time of day, weather, traffic, level editor,
 * every car unlocked): in development, or in a build made with
 * `VITE_DEV_TOOLS=1`, as the GitHub Pages previews of all branches but `main` are.
 */
export const DEV_TOOLS: boolean = !!import.meta.env.DEV || import.meta.env.VITE_DEV_TOOLS === '1';
