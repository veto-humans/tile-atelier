import { useEffect, useState } from 'react';
import { LayoutGroup, MotionConfig } from 'motion/react';
import { GameTableView } from './components/GameTableView';
import { LobbyView } from './components/LobbyView';
import { gameStore, type GameSnapshot } from './lib/game-client';

function getInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem('tile_atelier_theme');
  if (saved === 'dark' || saved === 'light') return saved;
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export default function App() {
  const [snapshot, setSnapshot] = useState<GameSnapshot>(() => gameStore.getSnapshot());
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);

  useEffect(() => {
    const unsub = gameStore.subscribe(setSnapshot);
    return unsub;
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('tile_atelier_theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#24181b' : '#f5eced');
    }
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === 'light' ? 'dark' : 'light'));

  const handleExit = () => {
    gameStore.disconnect();
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  };

  const inGame =
    snapshot.room !== null &&
    (snapshot.room.phase === 'playing' || snapshot.room.phase === 'finished');

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup>
        {inGame ? (
          <GameTableView
            snapshot={snapshot}
            theme={theme}
            onToggleTheme={toggleTheme}
            onExit={handleExit}
          />
        ) : (
          <LobbyView snapshot={snapshot} theme={theme} onToggleTheme={toggleTheme} />
        )}
      </LayoutGroup>
    </MotionConfig>
  );
}
