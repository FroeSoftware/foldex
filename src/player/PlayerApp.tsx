import React, { useEffect, useRef, useState } from 'react';
import {
  Antenna,
  Maximize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { PlayerPayload } from '../types';
import { attachStream } from '../utils/iptvEngine';
import { useT } from '../i18n';

/**
 * The standalone IPTV player window. It owns playback only; channel
 * browsing stays in the main window. Playback outcomes are reported back
 * so the main window's dead-stream filter stays accurate.
 */
export const PlayerApp: React.FC<{ payload: PlayerPayload }> = ({ payload }) => {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [connecting, setConnecting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  useEffect(() => {
    document.title = payload.title;
  }, [payload.title]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !payload.streamUrl) return;
    setConnecting(true);
    setFailed(false);
    setPlaying(false);
    const cleanup = attachStream(video, payload.streamUrl, {
      allowPrivateHosts: payload.allowPrivateHosts === true,
      onFatalError: () => {
        setFailed(true);
        setConnecting(false);
        window.foldexPlayer?.reportPlayerResult(payload.streamUrl, false);
      },
    });
    const onPlaying = () => {
      setPlaying(true);
      setConnecting(false);
      window.foldexPlayer?.reportPlayerResult(payload.streamUrl, true);
    };
    const onPause = () => setPlaying(false);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.volume = volume;
    video.muted = muted;
    video.play().catch(() => {});
    return () => {
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      cleanup();
    };
    // Volume/mute are applied live by their controls; re-attaching on every
    // slider move would restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload.streamUrl, retryNonce]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  };

  return (
    <div className="player-window">
      <header className="player-window-header">
        <div className="player-window-titles">
          <span className="player-window-title">{payload.title}</span>
          {payload.subtitle && (
            <span className="player-window-subtitle">{payload.subtitle}</span>
          )}
        </div>
        <button
          type="button"
          className="player-ctrl-btn player-close-btn"
          onClick={() => window.foldexPlayer?.closePlayer()}
          title={t('iptv.playerClose')}
          aria-label={t('iptv.playerClose')}
        >
          <X size={17} />
        </button>
      </header>

      <div className="iptv-player-stage player-window-stage" ref={stageRef}>
        <video ref={videoRef} className="iptv-player-video" playsInline />
        {connecting && !failed && (
          <div className="iptv-player-overlay">
            <RefreshCw size={26} className="spin-icon" />
            <span>{t('iptv.playerConnecting')}</span>
          </div>
        )}
        {failed && (
          <div className="iptv-player-overlay">
            <Antenna size={30} />
            <span>{t('iptv.playerError')}</span>
            <button
              type="button"
              className="ubuntu-btn primary"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              <RotateCcw size={14} />
              <span>{t('iptv.playerRetry')}</span>
            </button>
          </div>
        )}
        <div className="iptv-player-controls">
          <button
            type="button"
            className="player-ctrl-btn"
            onClick={togglePlay}
            title={playing ? t('iptv.playerPause') : t('iptv.playerPlay')}
          >
            {playing ? <Pause size={17} /> : <Play size={17} />}
          </button>
          <button
            type="button"
            className="player-ctrl-btn"
            onClick={() => {
              const video = videoRef.current;
              if (!video) return;
              video.muted = !video.muted;
              setMuted(video.muted);
            }}
            title={muted ? t('iptv.playerUnmute') : t('iptv.playerMute')}
          >
            {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            className="ubuntu-slider player-volume"
            onChange={(e) => {
              const v = Number(e.target.value) / 100;
              setVolume(v);
              if (videoRef.current) {
                videoRef.current.volume = v;
                videoRef.current.muted = v === 0;
                setMuted(v === 0);
              }
            }}
            aria-label={t('settings.musicVolume')}
          />
          <span className="channel-live-badge player-live">{t('iptv.live')}</span>
          <button
            type="button"
            className="player-ctrl-btn"
            onClick={() => {
              stageRef.current?.requestFullscreen?.().catch(() => {});
            }}
            title={t('iptv.playerFullscreen')}
          >
            <Maximize size={17} />
          </button>
        </div>
      </div>
    </div>
  );
};
