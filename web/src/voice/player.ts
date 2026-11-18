// Clip player (voice design §6.4): plays clip urls back to back. A clip that fails to load is skipped;
// play() while playing stops the first; stop() resolves the running play() with 'stopped'.
export interface Player {
  play(urls: string[], onIndex?: (i: number) => void): Promise<'done' | 'stopped'>;
  stop(): void;
}

export function createPlayer(makeAudio: (url: string) => HTMLAudioElement = (url) => new Audio(url)): Player {
  let current: { stop: () => void } | null = null;

  function stop() {
    const c = current;
    current = null;
    c?.stop();
  }

  function play(urls: string[], onIndex?: (i: number) => void): Promise<'done' | 'stopped'> {
    stop();
    return new Promise((resolve) => {
      let finished = false;
      let audio: HTMLAudioElement | null = null;
      let next: () => void = () => {};
      const detach = () => {
        audio?.removeEventListener('ended', next);
        audio?.removeEventListener('error', next);
      };
      const me = {
        stop: () => {
          if (finished) return;
          finished = true;
          detach();
          try { audio?.pause(); } catch { /* already gone */ }
          resolve('stopped');
        },
      };
      current = me;

      const playAt = (i: number) => {
        if (finished) return;
        if (i >= urls.length) {
          finished = true;
          if (current === me) current = null;
          resolve('done');
          return;
        }
        let moved = false;
        next = () => {
          if (moved || finished) return;
          moved = true;
          detach();
          playAt(i + 1);
        };
        try {
          audio = makeAudio(urls[i]!);
          audio.addEventListener('ended', next);
          audio.addEventListener('error', next); // a clip that fails to load is skipped
          onIndex?.(i);
          const p = audio.play();
          if (p && typeof p.catch === 'function') p.catch(() => next());
        } catch {
          next();
        }
      };
      playAt(0);
    });
  }

  return { play, stop };
}
