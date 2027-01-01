import { useCallback, useEffect, useState } from 'react';
import { TouchControls } from './components/TouchControls';
import { useGameCanvas, useGameEventListener, useGameWorld, useHostState, useMenuOpen } from './hooks';
import { HostProblem, LoadingScreen } from './ui/LoadingScreen';
import { GameMenu, type MenuPage } from './ui/menu/GameMenu';
import { keyName } from './ui/menu/keyName';
import { MenuButtons } from './ui/hud/MenuButtons';
import { MinimapPanel } from './ui/hud/MinimapPanel';
import { DisabledNotice, RepairedNotice, RoomNotice } from './ui/hud/CarNotices';
import { FrameReadout } from './ui/hud/FrameReadout';
import { DriveHud } from './ui/hud/DriveHud';
import { MissionNotes } from './ui/hud/MissionNotes';
import { ButtonEditor } from './ui/hud/ButtonEditor';
import { useButtonLook, useHudLayout } from './ui/hud/useHudLayout';
import type { Rect } from './game/mirrorLayout';
import { RearViewMirrorFrame } from './ui/hud/RearViewMirrorFrame';
import { BigNotice } from './ui/hud/BigNotice';
import { RaceStandingsList } from './ui/hud/RaceStandingsList';
import { ClassRaceNotice } from './ui/hud/ClassRaceNotice';
import { DuelCount } from './ui/hud/DuelNotices';
import { CourseNotice } from './ui/hud/CourseNotice';
import { RaceOnNotice } from './ui/hud/RaceOnNotice';
import { SmallGoalNotice } from './ui/hud/SmallGoalNotice';
import { SpottedNotice } from './ui/hud/SpottedNotice';
import { PoliceRadioNotice } from './ui/hud/PoliceRadioNotice';
import { StepNotice } from './ui/hud/StepNotice';
import { RadioNotice } from './ui/hud/RadioNotice';
import { SyncNotice } from './ui/hud/SyncNotice';
import { Toolbar } from './ui/hud/Toolbar';
import { TransitionNotice, TransitionOverlays } from './ui/hud/TransitionOverlays';
import { UpdateNotice } from './ui/hud/UpdateNotice';
import { RaceOffer } from './ui/hud/RaceOffer';
import { RaceCountdown, RacePanel } from './ui/hud/RacePanel';
import { ReplayOverlay } from './ui/hud/ReplayOverlay';
import { screenFor } from './ui/screenFor';
import { useStage } from './ui/stage';
import { useTelemetry } from './ui/useTelemetry';

const boxStyle = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h });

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
  const { status } = useHostState();
  const loading = status === 'loading';
  /** With no world there is nothing to read or to steer: no HUD then, whatever covers the picture. */
  const driving = screenFor(status) === 'hud';
  const retroMode = useTelemetry((s) => s.retroMode);
  const transmissionMode = useTelemetry((s) => s.transmissionMode);
  const signalMode = useTelemetry((s) => s.signalMode);
  const touchGas = useTelemetry((s) => s.touchGas);
  const replayActive = useTelemetry((s) => s.replayActive);

  /** The page the menu is on, null while driving. */
  const [menu, setMenu] = useState<MenuPage | null>(null);
  const [lastPage, setLastPage] = useState<MenuPage>('map');
  const [touchEnabled, setTouchEnabled] = useState<boolean>(() => detectTouchDevice());

  const stage = useStage();
  const { layout, board, held } = useHudLayout(touchEnabled, stage, transmissionMode === 'manual' || signalMode === 'manual');
  const { opacity } = useButtonLook();
  /** The touch buttons are being moved: the world stands still as for the menu. */
  const [movingButtons, setMovingButtons] = useState(false);

  /** The small map: Tab or the toolbar switch it. */
  const [mapShown, setMapShown] = useState(true);
  const toggleMap = useCallback(() => setMapShown((v) => !v), []);
  useGameEventListener('MINIMAP_TOGGLE_REQUESTED', toggleMap);

  const mapKeys = world?.input.getBindings().openWorldMap ?? [];

  useMenuOpen(menu !== null || movingButtons);
  const openMenu = useCallback((page: MenuPage) => {
    setLastPage(page);
    setMenu(page);
  }, []);
  const drive = useCallback(() => setMenu(null), []);
  const moveButtons = useCallback(() => {
    setMenu(null);
    setMovingButtons(true);
  }, []);
  // Straight back to the road, to try them.
  const buttonsMoved = useCallback(() => setMovingButtons(false), []);

  // From the game's own input (any device), which only listens while the menu is closed.
  useGameEventListener('WORLD_MAP_REQUESTED', () => openMenu('map'));

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (loading) return;
      // The key mapper is waiting for a key: it gets this one, Escape too.
      if (world?.input.keyboard.capturing) return;
      if (e.key === 'Escape') {
        if (movingButtons) buttonsMoved();
        else if (menu) drive();
        else if (replayActive) world?.exitReplayTheatre();
        else openMenu(lastPage);
        return;
      }
      const typing = e.target instanceof HTMLElement && e.target.matches('input:not([type=range]):not([type=checkbox]), textarea');
      if (!menu || e.repeat || typing || !world?.input.getBindings().openWorldMap.includes(e.code)) return;
      // Kept from the game, which would open the map again.
      e.stopPropagation();
      if (menu === 'map') drive();
      else openMenu('map');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [menu, lastPage, replayActive, loading, world, openMenu, drive, movingButtons, buttonsMoved]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950 select-none touch-none">
      {/* Full-Viewport WebGL2 City Canvas */}
      <canvas ref={canvasRef} className={`w-full h-full block touch-none ${retroMode ? 'pixelated-canvas' : ''}`} />
      <TransitionOverlays />
      {driving && replayActive && <ReplayOverlay />}

      {driving && !replayActive && (
        <>
          <DriveHud layout={layout} />
          <RearViewMirrorFrame frame={layout.mirror} stage={stage} touch={layout.touch} />
          <div className="pointer-events-none absolute inset-0 z-10">
            <RaceStandingsList layout={layout} />
            <MinimapPanel layout={layout} visible={mapShown} onOpenMap={() => openMenu('map')} />
            <MenuButtons layout={layout} mapKey={mapKeys.length > 0 ? keyName(mapKeys[0]) : null} onMap={() => openMenu('map')} onMenu={() => openMenu(lastPage)} />
            {layout.offer && <RaceOffer layout={layout} />}
            <FrameReadout layout={layout} />
            {layout.events && (
              <div data-hud="events" className="absolute flex flex-col items-end gap-3 overflow-y-auto text-left" style={{ ...boxStyle(layout.events), fontSize: layout.font.msg }}>
                <RaceOffer layout={layout} />
                <MissionNotes />
                <RacePanel />
              </div>
            )}
          </div>
        </>
      )}
      <div data-hud="notices" className="pointer-events-none absolute z-20 flex flex-col items-center gap-2 overflow-y-auto text-center" style={{ ...boxStyle(layout.notices), fontSize: layout.font.msg }}>
        <RaceCountdown />
        <BigNotice />
        <DisabledNotice />
        <RepairedNotice />
        <TransitionNotice />
        <ClassRaceNotice />
        {!layout.events && !replayActive && <MissionNotes />}
        {!layout.events && !replayActive && <RacePanel compact />}
        {!replayActive && <StepNotice />}
        {!replayActive && <SpottedNotice />}
        {!replayActive && <RaceOnNotice />}
        {!replayActive && <CourseNotice />}
        {!replayActive && <SmallGoalNotice />}
        {!replayActive && <DuelCount />}
        {!replayActive && <PoliceRadioNotice />}
        <RadioNotice />
        <RoomNotice />
        <SyncNotice />
        <UpdateNotice />
      </div>

      {driving && !replayActive && !menu && !movingButtons && <Toolbar layout={layout} opacity={opacity} mapShown={mapShown} onToggleMap={toggleMap} />}
      {driving && touchEnabled && !replayActive && !menu && !movingButtons && (
        <TouchControls
          layout={layout}
          opacity={opacity}
          touchAdapter={world?.input.touch ?? null}
          transmissionMode={transmissionMode}
          signalMode={signalMode}
          gas={touchGas}
          onRewindHeld={(held) => world?.setHudRewindHeld(held)}
        />
      )}

      {movingButtons && <ButtonEditor layout={layout} board={board} held={held} gas={touchGas} transmissionMode={transmissionMode} signalMode={signalMode} onDone={buttonsMoved} />}

      {menu && <GameMenu page={menu} onPage={openMenu} onDrive={drive} touchEnabled={touchEnabled} onToggleTouch={() => setTouchEnabled((v) => !v)} onMoveButtons={moveButtons} />}

      <LoadingScreen />
      <HostProblem />
    </div>
  );
}
