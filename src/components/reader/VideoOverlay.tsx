import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { GripHorizontal, Maximize2, Minimize2, Pause, Play, X } from 'lucide-react';
import { formatTime } from './AudioPlayerBar';

interface SubtitleCue {
  text: string;
  startMs: number;
  endMs: number;
}

interface VideoOverlayProps {
  videoUrl: string;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  currentTimeMs: number;
  isPlaying: boolean;
  subtitles?: SubtitleCue[];
  onTimeUpdate: (timeMs: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onVideoReady: (video: HTMLVideoElement) => void;
  onPlayPause: () => void;
  onSeek: (timeMs: number) => void;
  onClose: () => void;
}

const MIN_WIDTH = 360;
const MIN_HEIGHT = 240;
const INITIAL_WIDTH = 520;
const INITIAL_HEIGHT = 360;

export function VideoOverlay({ videoUrl, audioRef, currentTimeMs, isPlaying, subtitles, onTimeUpdate, onPlayStateChange, onVideoReady, onPlayPause, onSeek, onClose }: VideoOverlayProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [position, setPosition] = useState(() => ({
    x: Math.max(0, (window.innerWidth - INITIAL_WIDTH) / 2),
    y: Math.max(0, (window.innerHeight - INITIAL_HEIGHT) / 2 - 60),
  }));
  const [size, setSize] = useState({ width: INITIAL_WIDTH, height: INITIAL_HEIGHT });
  const [isMaximized, setIsMaximized] = useState(false);
  const savedSizeRef = useRef({ width: INITIAL_WIDTH, height: INITIAL_HEIGHT, x: 0, y: 0 });
  const [videoDurationMs, setVideoDurationMs] = useState(0);
  const [showSubtitles, setShowSubtitles] = useState(false);

  // Local seek state for smooth slider dragging
  const [localTimeMs, setLocalTimeMs] = useState(currentTimeMs);
  const [isSeeking, setIsSeeking] = useState(false);

  useEffect(() => {
    if (!isSeeking) {
      setLocalTimeMs(currentTimeMs);
    }
  }, [currentTimeMs, isSeeking]);

  // Find active subtitle
  const activeSubtitle = subtitles?.find(
    (cue) => localTimeMs >= cue.startMs && localTimeMs < cue.endMs,
  ) ?? null;

  const [isDragging, setIsDragging] = useState(false);
  const dragOffset = useRef({ x: 0, y: 0 });

  const [isResizing, setIsResizing] = useState(false);
  const resizeStart = useRef({ x: 0, y: 0, width: 0, height: 0 });

  // Pause audio element while video overlay is open
  useEffect(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
    }
    return () => {
      // When overlay closes, sync time back to audio
      const video = videoRef.current;
      const a = audioRef.current;
      if (video && a) {
        a.currentTime = video.currentTime;
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Video timeupdate → sync to parent (for word highlighting)
  const onVideoTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    onTimeUpdate(video.currentTime * 1000);
  }, [onTimeUpdate]);

  // Video play/pause → sync to parent
  const onVideoPlay = useCallback(() => onPlayStateChange(true), [onPlayStateChange]);
  const onVideoPause = useCallback(() => onPlayStateChange(false), [onPlayStateChange]);

  // Toolbar seek → sync to video
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const timeDiff = Math.abs(video.currentTime * 1000 - currentTimeMs);
    if (timeDiff > 500) {
      video.currentTime = currentTimeMs / 1000;
    }
  }, [currentTimeMs]);

  // Toolbar play/pause → sync to video
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying && video.paused) {
      video.play().catch(() => {});
    } else if (!isPlaying && !video.paused) {
      video.pause();
    }
  }, [isPlaying]);

  // Drag handlers
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsDragging(true);
    dragOffset.current = { x: e.clientX - position.x, y: e.clientY - position.y };
  }, [position]);

  useEffect(() => {
    if (!isDragging) return;
    const handleMove = (e: MouseEvent) => {
      setPosition({
        x: Math.max(0, Math.min(e.clientX - dragOffset.current.x, window.innerWidth - 100)),
        y: Math.max(0, Math.min(e.clientY - dragOffset.current.y, window.innerHeight - 40)),
      });
    };
    const handleUp = () => setIsDragging(false);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDragging]);

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsResizing(true);
    resizeStart.current = { x: e.clientX, y: e.clientY, width: size.width, height: size.height };
  }, [size]);

  useEffect(() => {
    if (!isResizing) return;
    const handleMove = (e: MouseEvent) => {
      const newWidth = Math.max(MIN_WIDTH, resizeStart.current.width + (e.clientX - resizeStart.current.x));
      const newHeight = Math.max(MIN_HEIGHT, resizeStart.current.height + (e.clientY - resizeStart.current.y));
      setSize({ width: newWidth, height: newHeight });
    };
    const handleUp = () => setIsResizing(false);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isResizing]);

  const toggleMaximize = () => {
    if (isMaximized) {
      setSize(savedSizeRef.current);
      setPosition({ x: savedSizeRef.current.x, y: savedSizeRef.current.y });
    } else {
      savedSizeRef.current = { ...size, x: position.x, y: position.y };
      setSize({ width: window.innerWidth, height: window.innerHeight });
      setPosition({ x: 0, y: 0 });
    }
    setIsMaximized(!isMaximized);
  };

  return (
    <AnimatePresence>
      <motion.div
        ref={containerRef}
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        className="fixed z-[250] bg-black rounded-xl overflow-hidden shadow-2xl border border-white/10 flex flex-col"
        style={{
          left: position.x,
          top: position.y,
          width: isMaximized ? '100vw' : size.width,
          height: isMaximized ? '100vh' : size.height,
          userSelect: isDragging || isResizing ? 'none' : undefined,
        }}
      >
        <div
          className="flex items-center justify-between px-3 py-2 bg-white/10 cursor-grab active:cursor-grabbing flex-shrink-0"
          onMouseDown={handleDragStart}
        >
          <div className="flex items-center gap-2 text-white/70 text-[11px] font-medium">
            <GripHorizontal size={14} />
            <span>Video</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={(e) => { e.stopPropagation(); toggleMaximize(); }}
              className="w-6 h-6 flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            >
              {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
            <button
              onClick={(e) => { e.stopPropagation(); onClose(); }}
              className="w-6 h-6 flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-black flex items-center justify-center min-h-0 relative group">
          <video
            ref={videoRef}
            src={videoUrl}
            className="w-full h-full object-contain"
            onTimeUpdate={onVideoTimeUpdate}
            onPlay={onVideoPlay}
            onPause={onVideoPause}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget as HTMLVideoElement;
              v.currentTime = currentTimeMs / 1000;
              setVideoDurationMs(v.duration * 1000);
              onVideoReady(v);
            }}
            onDurationChange={(e) => {
              const v = e.currentTarget as HTMLVideoElement;
              if (v.duration && isFinite(v.duration)) {
                setVideoDurationMs(v.duration * 1000);
              }
            }}
          />

          {/* Subtitle */}
          {showSubtitles && activeSubtitle && (
            <div className="absolute bottom-10 left-0 right-0 flex justify-center pointer-events-none">
              <span className="bg-black/70 text-white text-base font-medium px-3 py-1.5 text-center w-full leading-relaxed">
                {activeSubtitle.text}
              </span>
            </div>
          )}

          {/* Bottom control bar */}
          <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent pt-8 pb-2 px-3 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
            <div className="flex items-center gap-2">
              <button
                onClick={(e) => { e.stopPropagation(); onPlayPause(); }}
                className="w-7 h-7 flex items-center justify-center rounded-full text-white/90 hover:text-white hover:bg-white/10 transition-colors flex-shrink-0"
              >
                {isPlaying ? <Pause size={14} /> : <Play size={14} className="ml-0.5" />}
              </button>
              <span className="text-[11px] text-white/70 font-mono tabular-nums flex-shrink-0 w-10 text-right">
                {formatTime(localTimeMs)}
              </span>
              <input
                type="range"
                min={0}
                max={videoDurationMs || 1}
                value={localTimeMs}
                onMouseDown={() => setIsSeeking(true)}
                onTouchStart={() => setIsSeeking(true)}
                onChange={(e) => {
                  const ms = Number(e.target.value);
                  setLocalTimeMs(ms);
                }}
                onMouseUp={(e) => {
                  setIsSeeking(false);
                  const ms = Number((e.target as HTMLInputElement).value);
                  onSeek(ms);
                }}
                onTouchEnd={(e) => {
                  setIsSeeking(false);
                  const ms = Number((e.target as HTMLInputElement).value);
                  onSeek(ms);
                }}
                className="flex-1 min-w-0 h-1 appearance-none bg-white/20 rounded-full outline-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer"
              />
              {subtitles && subtitles.length > 0 && (
                <button
                  onClick={(e) => { e.stopPropagation(); setShowSubtitles(!showSubtitles); }}
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 transition-colors ${showSubtitles ? 'text-white bg-white/20' : 'text-white/40 hover:text-white/70'}`}
                  title={showSubtitles ? 'Hide subtitles' : 'Show subtitles'}
                >
                  CC
                </button>
              )}
              <span className="text-[11px] text-white/50 font-mono tabular-nums flex-shrink-0 w-10">
                {formatTime(videoDurationMs)}
              </span>
            </div>
          </div>
        </div>

        {!isMaximized && (
          <div
            className="absolute bottom-0 right-0 w-4 h-4 cursor-se-resize"
            onMouseDown={handleResizeStart}
          >
            <svg viewBox="0 0 16 16" className="w-3 h-3 text-white/30 absolute bottom-0.5 right-0.5">
              <path d="M12 16 L16 16 L16 12" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M7 16 L16 16 L16 7" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </div>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
