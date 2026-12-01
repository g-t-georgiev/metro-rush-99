import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { GameHostProvider } from './hooks';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <GameHostProvider>
    <App />
  </GameHostProvider>,
);
