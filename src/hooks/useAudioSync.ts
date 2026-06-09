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

    const audio = new Audio(audioUrl);
    audioRef.current = audio;
    audio.preload = 'auto';

    const onLoadedMetadata = () => {
      setDurationMs(audio.duration * 1000);
      setIsLoaded(true);
    };
    const onTimeUpdate = () => {
      setCurrentTimeMs(audio.currentTime * 1000);
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onEnded = () => {
      setIsPlaying(false);
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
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
