import React, { useEffect, useRef, useState } from 'react';
import { Music, Pause, Play, SkipBack, SkipForward, Volume2 } from 'lucide-react';
import { AudioSettings } from '../types';
import { toMediaUrl } from '../utils/mediaUrl';
import { useT } from '../i18n';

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
  const t = useT();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  // Consecutive load/play failures (missing or unreadable files). A bad
  // track is skipped; if every track fails in a row, playback stops
  // instead of looping through the pool forever.
  const failuresRef = useRef(0);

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
    if (dir === 1 && audio.shuffle && audio.tracks.length > 1) {
      let nextIdx = idx;
      while (nextIdx === idx) {
        nextIdx = Math.floor(Math.random() * audio.tracks.length);
      }
      onSelectTrack(audio.tracks[nextIdx].id);
      return;
    }
    const nextIdx = (idx + dir + audio.tracks.length) % audio.tracks.length;
    onSelectTrack(audio.tracks[nextIdx].id);
  };

  const handleTrackError = () => {
    setIsPlaying(false);
    failuresRef.current += 1;
    if (audio.tracks.length > 1 && failuresRef.current < audio.tracks.length) {
      handleStep(1);
    }
  };

  return (
    <div className="mini-audio-bar">
      <audio
        ref={audioRef}
        onPlaying={() => {
          failuresRef.current = 0;
          setIsPlaying(true);
        }}
        onError={handleTrackError}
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
            {currentTrack ? currentTrack.name : t('audio.noMusic')}
          </div>
          <div className="mini-audio-sub">
            {isPausedByLaunch
              ? t('audio.pausedLaunch')
              : audio.enabled
                ? isPlaying
                  ? t('audio.playing')
                  : t('audio.ready')
                : t('audio.muted')}
          </div>
        </div>
      </div>

      {currentTrack && (
        <div className="mini-audio-controls">
          {audio.tracks.length > 1 && (
            <button type="button" className="audio-ctrl-btn" onClick={() => handleStep(-1)} title={t('audio.previous')}>
              <SkipBack size={13} />
            </button>
          )}
          <button
            type="button"
            className="audio-ctrl-btn primary"
            onClick={onToggleEnabled}
            title={audio.enabled ? t('audio.pauseMusic') : t('audio.playMusic')}
          >
            {audio.enabled && isPlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          {audio.tracks.length > 1 && (
            <button type="button" className="audio-ctrl-btn" onClick={() => handleStep(1)} title={t('audio.next')}>
              <SkipForward size={13} />
            </button>
          )}
          <Volume2 size={12} className="audio-vol-hint" />
        </div>
      )}
    </div>
  );
};
