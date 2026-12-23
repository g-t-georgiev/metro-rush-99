import { useEffect, useMemo, useState } from 'react';
import { hudLayout, type HudLayout, type HudScreen } from './hudLayout';

/** The safe insets only exist in CSS, so an element's padding carries them over. */
function safeInsets(): HudScreen['safe'] {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const out = { top: px(s.paddingTop), right: px(s.paddingRight), bottom: px(s.paddingBottom), left: px(s.paddingLeft) };
  probe.remove();
  return out;
}

const read = () => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio, safe: safeInsets() });

/** The HUD's layout for the window as it is now; a new one after a resize, a turn or a zoom. */
export function useHudLayout(touch: boolean): HudLayout {
  const [screen, setScreen] = useState(read);
  useEffect(() => {
    const onResize = () => setScreen(read());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return useMemo(() => hudLayout({ ...screen, touch }), [screen, touch]);
}
