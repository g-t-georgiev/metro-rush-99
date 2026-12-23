import { useEffect, useState } from 'react';
import { Gamepad2, Keyboard, RotateCcw, Smartphone, X } from 'lucide-react';
import {
  GAME_ACTION_LABELS,
  GameAction,
  GameInputController,
  KeyBindingMap,
} from '../engine/input';

interface ControlsMapperModalProps {
  open: boolean;
  onClose: () => void;
  controller: GameInputController | null;
  touchEnabled: boolean;
  onToggleTouch: () => void;
}

function formatKeyCode(code: string): string {
  return code
    .replace(/^Key/, '')
    .replace(/^Arrow/, '')
    .replace('Space', 'SPACE');
}

export function ControlsMapperModal({
  open,
  onClose,
  controller,
  touchEnabled,
  onToggleTouch,
}: ControlsMapperModalProps) {
  const [bindings, setBindings] = useState<KeyBindingMap | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listeningAction, setListeningAction] = useState<GameAction | null>(null);
  const [adapterStates, setAdapterStates] = useState<Array<{ id: string; label: string; enabled: boolean }>>([]);
  const [gamepadName, setGamepadName] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !controller) return;
    setBindings(controller.getBindings());
    setAdapterStates(
      controller.getAdapters().map((a) => ({ id: a.id, label: a.label, enabled: a.enabled })),
    );
    setGamepadName(controller.gamepad.connectedName);
  }, [open, controller]);

  useEffect(() => {
    if (!open) {
      controller?.keyboard.cancelCapture();
      setListeningAction(null);
    }
  }, [open, controller]);

  if (!open || !controller || !bindings) return null;

  const handleStartRebind = (action: GameAction) => {
    setListeningAction(action);
    controller.keyboard.captureNextKey((code) => {
      const takenFrom = controller.setActionBinding(action, code);
      setBindings(controller.getBindings());
      setListeningAction(null);
      setNotice(
        takenFrom
          ? `${formatKeyCode(code)} moved from ${GAME_ACTION_LABELS[takenFrom]} to ${GAME_ACTION_LABELS[action]}.`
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
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg max-h-[90cqh] flex flex-col bg-slate-950 border border-white/15 text-slate-100 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <h2 className="font-display text-base font-bold text-white">
            Input Adapters &amp; Key Bindings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Close controls settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Registered Input Plugins */}
          <section className="space-y-2">
            <div className="text-xs font-semibold text-amber-400">
              GameInputController Plugins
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
              <span className="text-xs text-slate-200">On-Screen Touch Pedals Overlay</span>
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
          </section>

          {/* Mappable Keyboard Actions */}
          <section className="space-y-2 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-amber-400">
                Mappable Keyboard Controls
              </span>
              <button
                type="button"
                onClick={handleReset}
                className="flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Defaults</span>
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
                          ? keys.map(formatKeyCode).join(' / ')
                          : 'Unbound'}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
