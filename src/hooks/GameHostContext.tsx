import { createContext, ReactNode, useContext, useState } from 'react';
import { GameHost } from '../game/GameHost';

const GameHostContext = createContext<GameHost | null>(null);

/** Provides one GameHost to the tree. Pass `host` to inject one (tests, previews). */
export function GameHostProvider({ host, children }: { host?: GameHost; children: ReactNode }) {
  const [value] = useState(() => host ?? new GameHost());
  return <GameHostContext.Provider value={value}>{children}</GameHostContext.Provider>;
}

export function useGameHost(): GameHost {
  const host = useContext(GameHostContext);
  if (!host) throw new Error('useGameHost must be used inside <GameHostProvider>');
  return host;
}
