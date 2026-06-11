import { useState, useEffect, useRef, useCallback } from 'react';

interface UseAudioSyncReturn {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  currentTimeMs: number;
  durationMs: number;
  isPlaying: boolean;
  isLoaded: boolean;
  playbackRate: number;
  play: () => void;
  pause: () => void;
  togglePlayPause: () => void;
  seek: (timeMs: number) => void;
  setPlaybackRate: (rate: number) => void;
}

export function useAudioSync(audioUrl: string): UseAudioSyncReturn {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(1);

  useEffect(() => {
    if (!audioUrl) return;

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retries = 0;
    const MAX_RETRIES = 20;

    const audio = new Audio();
    audioRef.current = audio;
    audio.preload = 'auto';

    const onLoadedMetadata = () => {
      if (cancelled) return;
      setDurationMs(audio.duration * 1000);
      setIsLoaded(true);
    };
    const onTimeUpdate = () => {
      if (cancelled) return;
      setCurrentTimeMs(audio.currentTime * 1000);
    };
    const onPlay = () => { if (!cancelled) setIsPlaying(true); };
    const onPause = () => { if (!cancelled) setIsPlaying(false); };
    const onEnded = () => { if (!cancelled) setIsPlaying(false); };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    function tryLoad() {
      if (cancelled) return;
      // Append a cache-busting query so failed loads get a fresh attempt after server-side file appears
      audio.src = `${audioUrl}${audioUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    }

    function onError() {
      if (cancelled) return;
      retries++;
      if (retries < MAX_RETRIES) {
        retryTimer = setTimeout(tryLoad, 2000);
      }
    }

    audio.addEventListener('error', onError);
    audio.addEventListener('stalled', () => {
      // stalled can fire before the file exists — treat as transient
    });

    tryLoad();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.pause();
      audio.src = '';
    };
  }, [audioUrl]);

  const play = useCallback(() => { audioRef.current?.play().catch(() => {}); }, []);
  const pause = useCallback(() => { audioRef.current?.pause(); }, []);
  const togglePlayPause = useCallback(() => {
    if (audioRef.current?.paused) { play(); } else { pause(); }
  }, [play, pause]);
  const seek = useCallback((timeMs: number) => {
    if (audioRef.current) audioRef.current.currentTime = timeMs / 1000;
  }, []);
  const setPlaybackRate = useCallback((rate: number) => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
    setPlaybackRateState(rate);
  }, []);

  return { audioRef, currentTimeMs, durationMs, isPlaying, isLoaded, playbackRate, play, pause, togglePlayPause, seek, setPlaybackRate };
}
