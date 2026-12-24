import { Pause } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ControlsMapperModal } from './components/ControlsMapperModal';
import { TouchControls } from './components/TouchControls';
import { WorldMapModal } from './components/WorldMapModal';
import { useGameCanvas, useGameEventListener, useGameWorld, useHostState, usePauseWhile } from './hooks';
import { ControlDrawer, DrawerTab } from './ui/drawer/ControlDrawer';
import { MinimapPanel } from './ui/hud/MinimapPanel';
import { DisabledNotice, RoomNotice } from './ui/hud/CarNotices';
import { DriveHud } from './ui/hud/DriveHud';
import { MissionNotes } from './ui/hud/MissionNotes';
import { useHudLayout } from './ui/hud/useHudLayout';
import type { Rect } from './game/mirrorLayout';
import { RearViewMirrorFrame } from './ui/hud/RearViewMirrorFrame';
import { BigNotice } from './ui/hud/BigNotice';
import { RaceStandingsList } from './ui/hud/RaceStandingsList';
import { ClassRaceNotice } from './ui/hud/ClassRaceNotice';
import { RadioNotice } from './ui/hud/RadioNotice';
import { SyncNotice } from './ui/hud/SyncNotice';
import { TransitionNotice, TransitionOverlays } from './ui/hud/TransitionOverlays';
import { UpdateNotice } from './ui/hud/UpdateNotice';
import { RaceCountdown, RacePanel } from './ui/hud/RacePanel';
import { ReplayTheatreOverlay } from './ui/hud/ReplayTheatreOverlay';
import { useStage } from './ui/stage';
import { useTelemetry } from './ui/useTelemetry';

const boxStyle = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h });
/** Messages are sized in `em`, so they grow with the read-outs. */
const messagePx = (scale: number) => Math.max(14, Math.min(30, 16 * scale));

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(pointer: coarse)').matches ||
    'ontouchstart' in window ||
    window.innerWidth < 768
  );
}

/**
 * Layout and UI-only state (which menus are open). The game lives in GameHost,
 * outside React; each HUD panel subscribes to just the telemetry fields it
 * shows, so this component does not re-render on telemetry ticks.
 */
export default function App() {
  const canvasRef = useGameCanvas();
  const world = useGameWorld();
  const host = useHostState();
  const retroMode = useTelemetry((s) => s.retroMode);
  const transmissionMode = useTelemetry((s) => s.transmissionMode);
  const replayActive = useTelemetry((s) => s.replayActive);

  const webglError = host.status === 'error' ? host.errorMessage : null;
  const contextLost = host.status === 'context-lost';

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('garage');
  const [controlsOpen, setControlsOpen] = useState(false);
  const [worldMapOpen, setWorldMapOpen] = useState(false);
  const [touchEnabled, setTouchEnabled] = useState<boolean>(() => detectTouchDevice());

  const stage = useStage();
  const layout = useHudLayout(touchEnabled, stage);

  // Freeze the simulation (and the mission clock) while a menu covers the road.
  usePauseWhile('drawer', drawerOpen);
  usePauseWhile('controls', controlsOpen);
  usePauseWhile('worldmap', worldMapOpen);

  useGameEventListener('WORLD_MAP_TOGGLE_REQUESTED', () => {
    setControlsOpen(false);
    setDrawerOpen(false);
    setWorldMapOpen((v) => !v);
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (controlsOpen) {
        setControlsOpen(false);
        return;
      }
      if (worldMapOpen) {
        setWorldMapOpen(false);
        return;
      }
      if (replayActive) {
        world?.exitReplayTheatre();
        return;
      }
      setDrawerOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controlsOpen, worldMapOpen, replayActive, world]);

  const openDrawerTo = (targetTab: DrawerTab) => {
    setWorldMapOpen(false);
    if (drawerOpen && drawerTab === targetTab) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(targetTab);
      setDrawerOpen(true);
    }
  };

  const openWorldMap = () => {
    setControlsOpen(false);
    setDrawerOpen(false);
    setWorldMapOpen(true);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950 select-none touch-none">
      {/* Full-Viewport WebGL2 City Canvas */}
      <canvas ref={canvasRef} className={`w-full h-full block touch-none ${retroMode ? 'pixelated-canvas' : ''}`} />
      <TransitionOverlays />
      {replayActive && <ReplayTheatreOverlay />}

      {/* WebGL2 Fallback / Context Loss Overlay */}
      {(webglError || contextLost) && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-slate-950/95 p-6">
          <div className="max-w-md border border-slate-800 bg-slate-900 p-6 text-slate-100">
            <h1 className="font-display text-2xl font-bold text-amber-400">
              {contextLost ? 'WebGL2 Context Paused' : 'WebGL2 Unavailable'}
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              {webglError ?? 'Graphics hardware context was interrupted. Waiting for restoration.'}
            </p>
          </div>
        </div>
      )}

      {!replayActive && (
        <>
          <DriveHud layout={layout} />
          <RearViewMirrorFrame frame={layout.mirror} stage={stage} />
          <div className="pointer-events-none absolute inset-0 z-10">
            <RaceStandingsList layout={layout} />
            <MinimapPanel layout={layout} onOpenWorldMap={openWorldMap} />
            <button
              type="button"
              onClick={() => openDrawerTo('world')}
              className="hud-button hud-text absolute flex items-center justify-center rounded-full"
              style={boxStyle(layout.menu)}
              title="Pause & menu (Esc)"
              aria-label="Pause and menu"
            >
              <Pause style={{ width: '50%', height: '50%' }} />
            </button>
            {layout.events && (
              <div data-hud="events" className="absolute flex flex-col items-end gap-3 overflow-y-auto text-right" style={{ ...boxStyle(layout.events), fontSize: messagePx(layout.scale) }}>
                <MissionNotes />
                <RacePanel />
              </div>
            )}
          </div>
        </>
      )}
      <div data-hud="notices" className="pointer-events-none absolute z-20 flex flex-col items-center gap-2 overflow-y-auto text-center" style={{ ...boxStyle(layout.notices), fontSize: messagePx(layout.scale) }}>
        <RaceCountdown />
        <BigNotice />
        <DisabledNotice />
        <TransitionNotice />
        <ClassRaceNotice />
        {!layout.events && !replayActive && <MissionNotes />}
        {!layout.events && !replayActive && <RacePanel compact />}
        <RadioNotice />
        <RoomNotice />
        <SyncNotice />
        <UpdateNotice />
      </div>

      {touchEnabled && !replayActive && !drawerOpen && !controlsOpen && !worldMapOpen && (
        <TouchControls
          layout={layout}
          touchAdapter={world?.input.touch ?? null}
          transmissionMode={transmissionMode}
          onRewindHeld={(held) => world?.setHudRewindHeld(held)}
        />
      )}

      {drawerOpen && (
        <ControlDrawer
          tab={drawerTab}
          onTabChange={setDrawerTab}
          onClose={() => setDrawerOpen(false)}
          onOpenControls={() => setControlsOpen(true)}
          onOpenWorldMap={openWorldMap}
          touchEnabled={touchEnabled}
          onToggleTouch={() => setTouchEnabled((v) => !v)}
        />
      )}

      <WorldMapModal open={worldMapOpen} onClose={() => setWorldMapOpen(false)} />

      <ControlsMapperModal
        open={controlsOpen}
        onClose={() => setControlsOpen(false)}
        controller={world?.input ?? null}
        touchEnabled={touchEnabled}
        onToggleTouch={() => setTouchEnabled((v) => !v)}
      />
    </div>
  );
}
