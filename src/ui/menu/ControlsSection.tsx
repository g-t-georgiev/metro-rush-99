import { useEffect, useState } from 'react';
import { Gamepad2, Keyboard, RotateCcw, Smartphone } from 'lucide-react';
import {
  GAME_ACTION_LABELS,
  GameAction,
  KeyBindingMap,
} from '../../engine/input';
import { useGameWorld } from '../../hooks';
import { TOUCH_BUTTONS } from '../../game/content/touchButtons';
import { buttonPreference } from '../../game/services/ButtonPreference';
import { useButtonLook } from '../hud/useHudLayout';
import { useTelemetry } from '../useTelemetry';
import { keyName } from './keyName';

/** Which devices drive the car, the touch pedals, and the key for each action. */
export function ControlsSection({ touchEnabled, onToggleTouch, onMoveButtons }: { touchEnabled: boolean; onToggleTouch: () => void; onMoveButtons: () => void }) {
  const world = useGameWorld();
  const controller = world?.input ?? null;
  const touchGas = useTelemetry((s) => s.touchGas);
  const vibration = useTelemetry((s) => s.vibration);
  const { opacity } = useButtonLook();
  const [bindings, setBindings] = useState<KeyBindingMap | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listeningAction, setListeningAction] = useState<GameAction | null>(null);
  const [adapterStates, setAdapterStates] = useState<Array<{ id: string; label: string; enabled: boolean }>>([]);
  const [gamepadName, setGamepadName] = useState<string | null>(null);

  useEffect(() => {
    if (!controller) return;
    setBindings(controller.getBindings());
    setAdapterStates(
      controller.getAdapters().map((a) => ({ id: a.id, label: a.label, enabled: a.enabled })),
    );
    setGamepadName(controller.gamepad.connectedName);
    return () => controller.keyboard.cancelCapture();
  }, [controller]);

  if (!controller || !bindings) return null;

  const handleStartRebind = (action: GameAction) => {
    setListeningAction(action);
    controller.keyboard.captureNextKey((code) => {
      if (code === null) {
        setListeningAction(null);
        return;
      }
      const takenFrom = controller.setActionBinding(action, code);
      setBindings(controller.getBindings());
      setListeningAction(null);
      setNotice(
        takenFrom
          ? `${keyName(code)} moved from ${GAME_ACTION_LABELS[takenFrom]} to ${GAME_ACTION_LABELS[action]}.`
          : null,
      );
    });
  };

  const handleToggleAdapter = (id: string) => {
    const current = adapterStates.find((a) => a.id === id);
    if (!current) return;
    controller.setAdapterEnabled(id, !current.enabled);
    setAdapterStates(
      controller.getAdapters().map((a) => ({ id: a.id, label: a.label, enabled: a.enabled })),
    );
  };

  const handleReset = () => {
    controller.keyboard.cancelCapture();
    setListeningAction(null);
    setNotice(null);
    setBindings(controller.resetDefaultBindings());
  };

  return (
    <div className="space-y-5">
      {/* Registered Input Plugins */}
      <section className="space-y-2">
        <div className="text-xs font-semibold text-amber-400">
          Devices
        </div>
        <div className="grid grid-cols-1 stage-sm:grid-cols-3 gap-2">
          {adapterStates.map((ad) => (
            <button
              key={ad.id}
              type="button"
              onClick={() => handleToggleAdapter(ad.id)}
              className={`flex items-center justify-between px-3 py-2 text-xs border transition-colors cursor-pointer ${
                ad.enabled
                  ? 'bg-slate-900 border-amber-500/60 text-white'
                  : 'bg-slate-950 border-slate-800 text-slate-500'
              }`}
            >
              <span className="flex items-center gap-1.5">
                {ad.id === 'keyboard' ? (
                  <Keyboard className="w-3.5 h-3.5 text-amber-400" />
                ) : ad.id === 'gamepad' ? (
                  <Gamepad2 className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <Smartphone className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>{ad.label}</span>
              </span>
              <span className="font-mono-tabular">{ad.enabled ? 'ON' : 'OFF'}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
          <span>
            Gamepad: {gamepadName ? gamepadName : 'Connect a USB/Bluetooth controller and press any button'}
          </span>
        </div>

        <div className="flex items-center justify-between bg-slate-900/70 border border-white/10 px-3 py-2">
          <span className="text-xs text-slate-200">Pedals on the screen</span>
          <button
            type="button"
            onClick={onToggleTouch}
            className={`px-3 py-1 text-xs font-semibold cursor-pointer ${
              touchEnabled ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
            }`}
          >
            {touchEnabled ? 'Shown' : 'Hidden'}
          </button>
        </div>
        {touchEnabled && (
          <div className="flex items-center justify-between gap-3 bg-slate-900/70 border border-white/10 px-3 py-2">
            <span className="text-xs text-slate-200">
              Gas
              <span className="block text-slate-400">Automatic: the car drives by itself from your first touch until you hold Brake.</span>
            </span>
            <button
              type="button"
              onClick={() => world?.toggleTouchGas()}
              className={`shrink-0 px-3 py-1 text-xs font-semibold cursor-pointer ${touchGas === 'auto' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
            >
              {touchGas === 'auto' ? 'Automatic' : 'By hand'}
            </button>
          </div>
        )}
        {touchEnabled && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/70 border border-white/10 px-3 py-2">
            <span className="text-xs text-slate-200">Button opacity</span>
            <div className="flex gap-1.5" role="group" aria-label="Button opacity">
              {TOUCH_BUTTONS.opacities.map((o) => (
                <button
                  key={o}
                  type="button"
                  aria-pressed={o === opacity}
                  onClick={() => buttonPreference.setOpacity(o)}
                  className={`shrink-0 px-3 py-1 text-xs font-semibold cursor-pointer ${o === opacity ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
                >
                  {Math.round(o * 100)}%
                </button>
              ))}
            </div>
          </div>
        )}
        {touchEnabled && (
          <div className="flex items-center justify-between gap-3 bg-slate-900/70 border border-white/10 px-3 py-2">
            <span className="text-xs text-slate-200">
              Button places
              <span className="block text-slate-400">
                {world?.canPause === false ? 'Only while nobody else is in the room, as the game has to stop for it.' : 'Drag each button to where your thumbs are, and make it larger or smaller.'}
              </span>
            </span>
            <button
              type="button"
              disabled={!world?.canPause}
              onClick={onMoveButtons}
              className="shrink-0 px-3 py-1 text-xs font-semibold cursor-pointer bg-slate-800 text-slate-200 disabled:opacity-40 disabled:pointer-events-none"
            >
              Move buttons
            </button>
          </div>
        )}
        {touchEnabled && world?.canVibrate && (
          <div className="flex items-center justify-between gap-3 bg-slate-900/70 border border-white/10 px-3 py-2">
            <span className="text-xs text-slate-200">
              Vibration
              <span className="block text-slate-400">A short pulse for a crash, and a tick when N2O starts.</span>
            </span>
            <button
              type="button"
              onClick={() => world.toggleVibration()}
              className={`shrink-0 px-3 py-1 text-xs font-semibold cursor-pointer ${vibration ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
            >
              {vibration ? 'On' : 'Off'}
            </button>
          </div>
        )}
      </section>

      {/* Mappable Keyboard Actions */}
      <section className="space-y-2 border-t border-white/10 pt-4">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-amber-400">
            Keys
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Back to the usual keys</span>
          </button>
        </div>

        {notice && (
          <p className="mb-2 text-[11px] text-amber-300 font-mono-tabular" role="status">
            {notice}
          </p>
        )}
        <div className="divide-y divide-white/5 border border-white/10">
          {(Object.keys(GAME_ACTION_LABELS) as GameAction[]).map((action) => {
            const isListening = listeningAction === action;
            const keys = bindings[action];
            return (
              <div
                key={action}
                className="flex items-center justify-between px-3 py-2 text-xs bg-slate-900/40"
              >
                <span className="text-slate-200">{GAME_ACTION_LABELS[action]}</span>
                <button
                  type="button"
                  onClick={() => handleStartRebind(action)}
                  className={`px-2.5 py-1 font-mono-tabular border transition-colors cursor-pointer ${
                    isListening
                      ? 'bg-amber-500 border-amber-400 text-slate-950 font-bold'
                      : 'bg-slate-900 border-slate-700 text-slate-200 hover:border-amber-400'
                  }`}
                >
                  {isListening
                    ? 'Press any key...'
                    : keys.length > 0
                      ? keys.map(keyName).join(' / ')
                      : 'Unbound'}
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
