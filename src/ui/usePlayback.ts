// `<audio>` playback clamped to the routine window (plan §7; R5.2, R5.3).
//
// - Play starts at the window's first beat (or where the playhead is inside
//   the window) and stops at the window's final boundary.
// - Seeking is clamped to the window.
// - The position comes from `audio.currentTime`, read on timeupdate, seeked,
//   pause and ended, and on every animation frame while playing, so the
//   active move follows the song map's timestamps.
// - A seek before the audio has its metadata is remembered and applied once
//   it does; until then the page shows the requested position.
import type { RefObject } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { atWindowEnd, BOUNDARY_SNAP_S, clampToWindow, type PlayWindow } from './timeline.ts';

export interface Playback {
  /** Playhead time in excerpt seconds, clamped to the window. */
  time: number;
  playing: boolean;
  audioError: string | null;
  play(): void;
  pause(): void;
  seek(t: number): void;
}

const HAVE_METADATA = 1;

export function usePlayback(audioRef: RefObject<HTMLAudioElement | null>, win: PlayWindow): Playback {
  const [time, setTime] = useState(win.start_s);
  const [playing, setPlaying] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const winRef = useRef(win);
  winRef.current = win;
  const timeRef = useRef(win.start_s);
  /** A seek waiting for metadata. */
  const pending = useRef<number | null>(null);

  const show = useCallback((t: number) => {
    timeRef.current = t;
    setTime(t);
  }, []);

  const setAudioTime = useCallback((el: HTMLAudioElement, t: number) => {
    if (el.readyState >= HAVE_METADATA) {
      pending.current = null;
      el.currentTime = t;
    } else {
      pending.current = t;
    }
  }, []);

  /** Read the audio clock, enforce the window and publish the position. */
  const sync = useCallback(() => {
    const el = audioRef.current;
    if (!el || pending.current !== null) return;
    const w = winRef.current;
    const t = el.currentTime;
    if (atWindowEnd(w, t)) {
      if (!el.paused) el.pause();
      if (t > w.end_s) setAudioTime(el, w.end_s);
      show(w.end_s);
    } else if (t < w.start_s - BOUNDARY_SNAP_S) {
      setAudioTime(el, w.start_s);
      show(w.start_s);
    } else {
      show(clampToWindow(w, t));
    }
  }, [audioRef, setAudioTime, show]);

  const seek = useCallback(
    (t: number) => {
      const c = clampToWindow(winRef.current, t);
      show(c);
      const el = audioRef.current;
      if (el) setAudioTime(el, c);
    },
    [audioRef, setAudioTime, show],
  );

  const pause = useCallback(() => audioRef.current?.pause(), [audioRef]);

  const play = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    const w = winRef.current;
    // From the final boundary, start again at the first beat. Otherwise only seek if the audio element is off-position.
    if (atWindowEnd(w, timeRef.current)) {
      seek(w.start_s);
    } else if (el.readyState < HAVE_METADATA || Math.abs(el.currentTime - timeRef.current) > BOUNDARY_SNAP_S) {
      seek(timeRef.current);
    }
    setAudioError(null);
    el.play().catch((err: unknown) => {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setAudioError(`Playback did not start: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, [audioRef, seek]);

  // Audio element events.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onMetadata = () => {
      const t = pending.current;
      if (t !== null) {
        pending.current = null;
        el.currentTime = t;
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => {
      setPlaying(false);
      sync();
    };
    const onEnded = () => {
      setPlaying(false);
      show(winRef.current.end_s);
    };
    const onError = () => setAudioError('The excerpt could not be loaded. The timeline still works without sound.');
    el.addEventListener('loadedmetadata', onMetadata);
    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('timeupdate', sync);
    el.addEventListener('seeked', sync);
    el.addEventListener('error', onError);
    return () => {
      el.removeEventListener('loadedmetadata', onMetadata);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('timeupdate', sync);
      el.removeEventListener('seeked', sync);
      el.removeEventListener('error', onError);
    };
  }, [audioRef, sync, show]);

  // Follow the clock every frame while playing, so playback stops on the boundary.
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function tick() {
      sync();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, sync]);

  // A new window (another routine) starts paused at its first beat.
  useEffect(() => {
    audioRef.current?.pause();
    seek(win.start_s);
  }, [win.start_s, win.end_s, audioRef, seek]);

  return { time, playing, audioError, play, pause, seek };
}
