// The engine's state for React (the strip and the page).
import { useSyncExternalStore } from 'react';
import type { Engine, EngineState } from './engine';
import { watchOfflineEngine } from './slot';
import { currentEngine } from './start';

const none = () => () => undefined;

export function useEngine(): { engine: Engine; state: EngineState } | null {
  const engine = useSyncExternalStore(watchOfflineEngine, currentEngine);
  const state = useSyncExternalStore(engine ? engine.subscribe : none, () => engine?.state() ?? null);
  return engine && state ? { engine, state } : null;
}
