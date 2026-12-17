import React, { useEffect, useRef, useState } from 'react';
import { Music, Pause, Play, SkipBack, SkipForward, Volume2 } from 'lucide-react';
import { AudioSettings } from '../types';
import { toMediaUrl } from '../utils/mediaUrl';

interface MiniAudioBarProps {
  audio: AudioSettings;
  isPausedByLaunch: boolean;
  onSelectTrack: (trackId: string) => void;
  onToggleEnabled: () => void;
}

export const MiniAudioBar: React.FC<MiniAudioBarProps> = ({
  audio,
  isPausedByLaunch,
  onSelectTrack,
  onToggleEnabled,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);

  const currentTrack =
    audio.tracks.find((t) => t.id === audio.currentTrackId) ?? audio.tracks[0] ?? null;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = audio.volume;
    el.loop = audio.loop && audio.tracks.length <= 1;
  }, [audio.volume, audio.loop, audio.tracks.length]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!currentTrack || !audio.enabled || isPausedByLaunch) {
      el.pause();
      setIsPlaying(false);
      return;
    }

    const targetSrc = toMediaUrl(currentTrack.path);
    if (el.src !== targetSrc) {
      el.src = targetSrc;
    }
    el.play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }, [currentTrack?.path, audio.enabled, isPausedByLaunch]);

  const handleStep = (dir: 1 | -1) => {
    if (audio.tracks.length === 0) return;
    const idx = audio.tracks.findIndex((t) => t.id === currentTrack?.id);
    const nextIdx = (idx + dir + audio.tracks.length) % audio.tracks.length;
    onSelectTrack(audio.tracks[nextIdx].id);
  };

  return (
    <div className="mini-audio-bar">
      <audio
        ref={audioRef}
        onEnded={() => {
          if (audio.tracks.length > 1) {
            handleStep(1);
          } else if (audio.loop && audioRef.current) {
            audioRef.current.currentTime = 0;
            audioRef.current.play().catch(() => {});
          } else {
            setIsPlaying(false);
          }
        }}
      />

      <div className="mini-audio-info">
        <span className={`mini-audio-icon ${isPlaying ? 'spinning' : ''}`}>
          <Music size={14} />
        </span>
        <div className="mini-audio-meta">
          <div className="mini-audio-title">
            {currentTrack ? currentTrack.name : 'No menu music added'}
          </div>
          <div className="mini-audio-sub">
            {isPausedByLaunch
              ? 'Paused while game is open'
              : audio.enabled
                ? isPlaying
                  ? 'Playing menu soundtrack'
                  : 'Ready'
                : 'Music muted / off'}
          </div>
        </div>
      </div>

      {currentTrack && (
        <div className="mini-audio-controls">
          {audio.tracks.length > 1 && (
            <button type="button" className="audio-ctrl-btn" onClick={() => handleStep(-1)} title="Previous">
              <SkipBack size={13} />
            </button>
          )}
          <button
            type="button"
            className="audio-ctrl-btn primary"
            onClick={onToggleEnabled}
            title={audio.enabled ? 'Pause menu music' : 'Play menu music'}
          >
            {audio.enabled && isPlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          {audio.tracks.length > 1 && (
            <button type="button" className="audio-ctrl-btn" onClick={() => handleStep(1)} title="Next">
              <SkipForward size={13} />
            </button>
          )}
          <Volume2 size={12} className="audio-vol-hint" />
        </div>
      )}
    </div>
  );
};
