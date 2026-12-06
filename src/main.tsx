import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { levelPacks } from './game/content/levelPacks';
import { isPlaytestUrl } from './game/content/playtest';
import { PlaytestSession } from './game/playtestSession';
import { GameHostProvider } from './hooks';
// Listen for the browser's install offer from the start: it can fire before React renders.
import './pwa/installPrompt';
import { startServiceWorker } from './pwa/registerServiceWorker';
import { PlaytestBadge } from './ui/PlaytestBadge';
import './index.css';

/** Opened from the level editor's Play-test button: drive the editor's level and follow its edits. */
function startPlaytest(): PlaytestSession | null {
  if (!isPlaytestUrl(window.location.search)) return null;
  let store: Storage | null = null;
  try {
    store = window.localStorage;
  } catch {
    // Storage disabled: the session reports that there is no level.
  }
  const session = new PlaytestSession(store);
  session.listen();
  return session;
}

startServiceWorker();

// Downloaded cities join the catalog before the first world is built (and the saved city is checked against it).
void levelPacks.loadInstalled().finally(() => {
  const playtest = startPlaytest();
  createRoot(document.getElementById('root')!).render(
    <GameHostProvider host={playtest?.host}>
      <App />
      {playtest && <PlaytestBadge session={playtest} />}
    </GameHostProvider>,
  );
  void levelPacks.refresh();
});
