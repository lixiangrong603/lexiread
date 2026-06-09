import { Play, Pause } from 'lucide-react';

interface AudioPlayerBarProps {
  durationMs: number;
  currentTimeMs: number;
  isPlaying: boolean;
  playbackRate: number;
  onPlayPause: () => void;
  onSeek: (timeMs: number) => void;
  onSpeedChange: (rate: number) => void;
}

export function formatTime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5];

export default function AudioPlayerBar({
  durationMs,
  currentTimeMs,
  isPlaying,
  playbackRate,
  onPlayPause,
  onSeek,
  onSpeedChange,
}: AudioPlayerBarProps) {
  const progress = durationMs > 0 ? (currentTimeMs / durationMs) * 100 : 0;

  return (
    <div className="flex items-center gap-3 px-6 py-3 border-b border-border bg-bg/30">
      <button
        onClick={onPlayPause}
        className="w-9 h-9 flex items-center justify-center rounded-full bg-accent text-white hover:bg-opacity-90 transition-all flex-shrink-0"
        title={isPlaying ? 'Pause' : 'Play'}
      >
        {isPlaying ? <Pause size={16} /> : <Play size={16} className="ml-0.5" />}
      </button>

      <span className="text-xs text-text-secondary font-mono w-[60px] text-right flex-shrink-0">
        {formatTime(currentTimeMs)}
      </span>

      <input
        type="range"
        min={0}
        max={durationMs || 1}
        value={currentTimeMs}
        onChange={(e) => onSeek(Number(e.target.value))}
        className="flex-1 min-w-0 reader-slider"
      />

      <span className="text-xs text-text-muted font-mono w-[60px] flex-shrink-0">
        {formatTime(durationMs)}
      </span>

      <select
        value={playbackRate}
        onChange={(e) => onSpeedChange(Number(e.target.value))}
        className="bg-bg border border-border rounded-lg px-2 py-1 text-xs text-text-secondary focus:outline-none focus:ring-2 focus:ring-accent/20"
      >
        {SPEEDS.map((speed) => (
          <option key={speed} value={speed}>
            {speed}x
          </option>
        ))}
      </select>
    </div>
  );
}
