import { useEffect, useState } from 'react';
import { ControlsMapperModal } from './components/ControlsMapperModal';
import { TouchControls } from './components/TouchControls';
import { WorldMapModal } from './components/WorldMapModal';
import { useGameCanvas, useGameEventListener, useGameWorld, useHostState, usePauseWhile } from './hooks';
import { ControlDrawer, DrawerTab } from './ui/drawer/ControlDrawer';
import { CompactSpeedo, Dashboard, DisabledNotice } from './ui/hud/Dashboard';
import { HudHeader } from './ui/hud/HudHeader';
import { MinimapPanel } from './ui/hud/MinimapPanel';
import { MissionBanner } from './ui/hud/MissionBanner';
import { StatusLine } from './ui/hud/StatusLine';
import { RearViewMirrorFrame } from './ui/hud/RearViewMirrorFrame';
import { SplashNotice } from './ui/hud/SplashNotice';
import { ClassRaceNotice } from './ui/hud/ClassRaceNotice';
import { RadioNotice } from './ui/hud/RadioNotice';
import { SyncNotice } from './ui/hud/SyncNotice';
import { TransitionOverlays } from './ui/hud/TransitionOverlays';
import { UpdateNotice } from './ui/hud/UpdateNotice';
import { RacePanel } from './ui/hud/RacePanel';
import { ReplayTheatreOverlay } from './ui/hud/ReplayTheatreOverlay';
import { useTelemetry } from './ui/useTelemetry';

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
    <div className="relative w-screen h-[100dvh] overflow-hidden bg-slate-950 select-none touch-none">
      {/* Full-Viewport WebGL2 City Canvas */}
      <canvas ref={canvasRef} className={`w-full h-full block touch-none ${retroMode ? 'pixelated-canvas' : ''}`} />
      <SplashNotice />
      <RadioNotice />
      <ClassRaceNotice />
      <UpdateNotice />
      <SyncNotice />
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

      {/* Semantic HUD Overlay */}
      {!replayActive && <RearViewMirrorFrame />}
      {!replayActive && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-2.5 sm:p-4 md:p-5">
          <div className="flex flex-col gap-2">
            <HudHeader
              drawerOpen={drawerOpen}
              onOpenGarage={() => openDrawerTo('garage')}
              onOpenEvents={() => openDrawerTo('missions')}
              onOpenManual={() => openDrawerTo('manual')}
              onOpenWorldMap={openWorldMap}
              onTogglePauseMenu={() => openDrawerTo('world')}
            />

            <div className="flex items-start justify-between gap-2">
              <MinimapPanel onOpenWorldMap={openWorldMap} />
              <div data-hud="mission" className="flex min-w-0 flex-col items-end gap-2">
                <MissionBanner />
                {touchEnabled && <CompactSpeedo />}
              </div>
            </div>
            <div className="flex justify-end">
              <RacePanel />
            </div>
          </div>

          <DisabledNotice />

          <div className={`flex items-end justify-between gap-4 ${touchEnabled ? 'hidden sm:flex sm:mb-24 [@media(max-height:560px)]:hidden' : 'flex'}`}>
            <StatusLine />
            <Dashboard />
          </div>
        </div>
      )}

      {touchEnabled && !replayActive && !drawerOpen && !controlsOpen && !worldMapOpen && (
        <TouchControls touchAdapter={world?.input.touch ?? null} transmissionMode={transmissionMode} />
      )}

      {drawerOpen && (
        <ControlDrawer
          tab={drawerTab}
          onTabChange={setDrawerTab}
          onClose={() => setDrawerOpen(false)}
          onOpenControls={() => setControlsOpen(true)}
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
