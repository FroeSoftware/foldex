import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Antenna,
  Maximize,
  Minimize,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { PlayerPayload, TvRemoteCommand } from '../types';
import { attachStream } from '../utils/iptvEngine';
import { useT } from '../i18n';
import { useGamepadCommands } from '../hooks/useGamepad';

/**
 * The standalone IPTV player window. It owns playback only; channel
 * browsing stays in the main window. Playback outcomes are reported back
 * so the main window's dead-stream filter stays accurate.
 */
/** Idle time before fullscreen controls (and the cursor) hide. */
const CONTROLS_HIDE_MS = 2500;

export const PlayerApp: React.FC<{ payload: PlayerPayload }> = ({ payload }) => {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [connecting, setConnecting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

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
        window.nassauPlayer?.reportPlayerResult(payload.streamUrl, false);
      },
    });
    const onPlaying = () => {
      setPlaying(true);
      setConnecting(false);
      window.nassauPlayer?.reportPlayerResult(payload.streamUrl, true);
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
  }, [payload.streamUrl, retryNonce]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  };

  /* Fullscreen is the Electron window state, owned by the main
     process: the button asks over IPC and enter/leave events keep
     this UI in sync however fullscreen changes (button, Esc, or the
     window manager), so the toggle icon always matches reality.
     (HTML requestFullscreen is not used: the app's deny-all
     permission handler blocked it with "Permissions check failed".) */
  const isFullscreenRef = useRef(false);
  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
  }, [isFullscreen]);

  useEffect(() => {
    let active = true;
    const apply = (fs: boolean) => {
      if (!active) return;
      setIsFullscreen(fs);
      setControlsVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    };
    const off = window.nassauPlayer?.onFullscreenChanged(apply);
    window.nassauPlayer?.getFullscreen().then(apply).catch(() => {});
    return () => {
      active = false;
      off?.();
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    window.nassauPlayer?.setFullscreen(!isFullscreenRef.current).catch(() => {});
  }, []);

  /* TV Remote: playback commands from a paired phone arrive via main;
     playback state is reported back for the phone's display. */
  useEffect(() => {
    const off = window.nassauPlayer?.onRemoteControl((control) => {
      const video = videoRef.current;
      if (control.action === 'playpause') {
        togglePlay();
      } else if (control.action === 'volume' && video) {
        const v = Math.max(0, Math.min(1, video.volume + (control.delta ?? 0)));
        video.volume = v;
        video.muted = v === 0;
        setVolume(v);
        setMuted(v === 0);
      } else if (control.action === 'mute' && video) {
        video.muted = !video.muted;
        setMuted(video.muted);
      } else if (control.action === 'fullscreen') {
        toggleFullscreen();
      }
      wakeControls();
    });
    return () => off?.();
    // togglePlay/toggleFullscreen/wakeControls are stable enough for
    // this subscription; re-subscribing per render would churn IPC.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Gamepad input while the player window is focused. Commands go
     to main's shared remote dispatch (channel cycling, volume,
     Back-to-close), exactly like the phone remote. */
  useGamepadCommands(
    useCallback((command: TvRemoteCommand) => {
      void window.nassauPlayer?.gamepadCommand(command);
    }, []),
    true
  );

  useEffect(() => {
    window.nassauPlayer?.reportRemoteState({
      playing,
      volume,
      muted,
      title: payload.title,
    });
  }, [playing, volume, muted, payload.title]);

  /* Window fullscreen doesn't exit on Esc by itself — handle it here
     so Esc and the button stay in sync through the same IPC path. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreenRef.current) {
        window.nassauPlayer?.setFullscreen(false).catch(() => {});
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* In fullscreen the controls (and cursor) hide after a short idle;
     any pointer movement brings them back and restarts the countdown.
     Windowed mode always shows the controls. */
  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    if (isFullscreenRef.current) {
      hideTimerRef.current = window.setTimeout(
        () => setControlsVisible(false),
        CONTROLS_HIDE_MS
      );
    }
  }, []);

  useEffect(() => {
    if (isFullscreen) wakeControls();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    };
  }, [isFullscreen, wakeControls]);

  return (
    <div className="player-window">
      <div
        className={`iptv-player-stage player-window-stage ${
          isFullscreen && !controlsVisible ? 'controls-hidden' : ''
        }`}
        onPointerMove={wakeControls}
        onPointerDown={wakeControls}
      >
        <video ref={videoRef} className="iptv-player-video" playsInline />
        {/* Netflix-style title overlay: floats over the video and
            fades with the controls (the stage's controls-hidden
            class drives both). Closing is the window's own X. */}
        <div className="player-title-overlay" aria-hidden="true">
          <span className="player-title-overlay-title">{payload.title}</span>
          {payload.subtitle && (
            <span className="player-title-overlay-subtitle">{payload.subtitle}</span>
          )}
        </div>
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
        <div
          className="iptv-player-controls"
          onFocus={() => {
            // Keyboard users keep the controls while focus is inside them.
            setControlsVisible(true);
            if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
          }}
          onBlur={wakeControls}
        >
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
            onClick={toggleFullscreen}
            title={isFullscreen ? t('iptv.playerExitFullscreen') : t('iptv.playerFullscreen')}
            aria-label={isFullscreen ? t('iptv.playerExitFullscreen') : t('iptv.playerFullscreen')}
          >
            {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>
    </div>
  );
};
