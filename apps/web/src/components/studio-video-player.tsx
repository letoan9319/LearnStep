"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./studio-video-player.module.css";

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5] as const;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function StudioVideoPlayer({
  src,
  title,
  initialDuration = null,
}: {
  src: string;
  title: string;
  initialDuration?: number | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const progressTrackRef = useRef<HTMLDivElement>(null);
  const volumeTrackRef = useRef<HTMLDivElement>(null);
  const seekingRef = useRef(false);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() =>
    typeof initialDuration === "number" && Number.isFinite(initialDuration) && initialDuration > 0
      ? initialDuration
      : 0,
  );
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setBufferedEnd(0);
    setDuration(
      typeof initialDuration === "number" && Number.isFinite(initialDuration) && initialDuration > 0
        ? initialDuration
        : 0,
    );
  }, [src, initialDuration]);

  useEffect(() => {
    const getFullscreenElement = () =>
      document.fullscreenElement
      ?? (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement
      ?? null;
    const onFsChange = () => {
      const fsEl = getFullscreenElement();
      setIsFullscreen(Boolean(fsEl && containerRef.current && fsEl === containerRef.current));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
    };
  }, []);

  function syncBuffered(video: HTMLVideoElement) {
    if (!video.buffered.length) return;
    try {
      const end = video.buffered.end(video.buffered.length - 1);
      if (Number.isFinite(end)) setBufferedEnd(end);
    } catch {
      // Ignore empty buffered ranges.
    }
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }

  function seekBy(deltaSeconds: number) {
    const video = videoRef.current;
    if (!video) return;
    const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    const next = Math.max(0, Math.min(maxDur || 0, video.currentTime + deltaSeconds));
    video.currentTime = next;
    setCurrentTime(next);
  }

  function seekToPointer(clientX: number) {
    const track = progressTrackRef.current;
    const video = videoRef.current;
    if (!track || !video) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    if (maxDur <= 0) return;
    const targetTime = ratio * maxDur;
    video.currentTime = targetTime;
    setCurrentTime(targetTime);
  }

  function applyVolumePointer(clientX: number) {
    const track = volumeTrackRef.current;
    const video = videoRef.current;
    if (!track || !video) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const nextVol = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    video.volume = nextVol;
    video.muted = nextVol === 0;
    setVolume(nextVol);
    setMuted(nextVol === 0);
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || video.volume === 0) {
      const restored = volume > 0 ? volume : 1;
      video.muted = false;
      video.volume = restored;
      setMuted(false);
      setVolume(restored);
    } else {
      video.muted = true;
      setMuted(true);
    }
  }

  function cyclePlaybackRate() {
    const video = videoRef.current;
    if (!video) return;
    const idx = PLAYBACK_RATES.indexOf(playbackRate as (typeof PLAYBACK_RATES)[number]);
    const nextRate = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
    video.playbackRate = nextRate;
    setPlaybackRate(nextRate);
  }

  function toggleFullscreen() {
    const el = containerRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (!el) return;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const fsEl = document.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
    if (fsEl === el) {
      const exit = document.exitFullscreen?.bind(document) ?? doc.webkitExitFullscreen?.bind(doc);
      void Promise.resolve(exit?.()).catch(() => undefined);
    } else {
      const enter = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
      void Promise.resolve(enter?.()).catch(() => undefined);
    }
  }

  const effectiveDuration = duration > 0 ? duration : 0;
  const progressRatio = effectiveDuration > 0 ? Math.max(0, Math.min(1, currentTime / effectiveDuration)) : 0;
  const bufferedRatio = effectiveDuration > 0 ? Math.max(0, Math.min(1, bufferedEnd / effectiveDuration)) : 0;
  const progressPercent = progressRatio * 100;
  const bufferedPercent = bufferedRatio * 100;
  const effectiveVolume = muted ? 0 : volume;

  return (
    <div
      ref={containerRef}
      className={styles.playerShell}
      data-fullscreen={isFullscreen ? "true" : undefined}
      tabIndex={0}
      aria-label={`Trình phát video: ${title}`}
      onKeyDown={(event) => {
        if (event.key === " " || event.key.toLowerCase() === "k") {
          event.preventDefault();
          togglePlay();
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          seekBy(-5);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          seekBy(5);
        } else if (event.key.toLowerCase() === "m") {
          event.preventDefault();
          toggleMute();
        } else if (event.key.toLowerCase() === "f") {
          event.preventDefault();
          toggleFullscreen();
        }
      }}
    >
      <video
        ref={videoRef}
        playsInline
        preload="metadata"
        src={src}
        className={styles.videoElement}
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          if (Number.isFinite(video.duration) && video.duration > 0) {
            setDuration(video.duration);
          }
          syncBuffered(video);
        }}
        onDurationChange={(event) => {
          const d = event.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(event) => {
          if (seekingRef.current) return;
          setCurrentTime(event.currentTarget.currentTime);
        }}
        onProgress={(event) => syncBuffered(event.currentTarget)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          if (effectiveDuration > 0) setCurrentTime(effectiveDuration);
        }}
        onVolumeChange={(event) => {
          setMuted(event.currentTarget.muted);
          setVolume(event.currentTarget.volume);
        }}
      />

      <div className={styles.controlsBar}>
        <div
          ref={progressTrackRef}
          className={styles.progressTrack}
          role="slider"
          tabIndex={0}
          aria-label="Thanh tiến trình video"
          aria-valuemin={0}
          aria-valuemax={Math.round(effectiveDuration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${formatTime(currentTime)} / ${formatTime(effectiveDuration)}`}
          onPointerDown={(event) => {
            event.preventDefault();
            seekingRef.current = true;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            seekToPointer(event.clientX);
          }}
          onPointerMove={(event) => {
            if (!seekingRef.current) return;
            seekToPointer(event.clientX);
          }}
          onPointerUp={(event) => {
            if (!seekingRef.current) return;
            seekingRef.current = false;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
            seekToPointer(event.clientX);
          }}
          onPointerCancel={() => {
            seekingRef.current = false;
          }}
        >
          <div className={styles.trackRail}>
            <div className={styles.trackBuffered} style={{ width: `${bufferedPercent}%` }} />
            <div className={styles.trackPlayed} style={{ width: `${progressPercent}%` }} />
          </div>
          <div className={styles.trackThumb} style={{ left: `${progressPercent}%` }} />
        </div>

        <div className={styles.controlsRow}>
          <div className={styles.leftControls}>
            <button
              type="button"
              className={styles.ctrlBtn}
              aria-label={playing ? "Tạm dừng" : "Phát"}
              title={playing ? "Tạm dừng (Space)" : "Phát (Space)"}
              onClick={togglePlay}
            >
              {playing ? (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
                  <path d="M7 5.5v13a1 1 0 0 0 1.54.84l10-6.5a1 1 0 0 0 0-1.68l-10-6.5A1 1 0 0 0 7 5.5Z" />
                </svg>
              )}
            </button>

            <button
              type="button"
              className={styles.ctrlTextBtn}
              aria-label="Tua lùi 5 giây"
              title="Tua lùi 5 giây"
              onClick={() => seekBy(-5)}
            >
              -5s
            </button>
            <button
              type="button"
              className={styles.ctrlTextBtn}
              aria-label="Tua tới 5 giây"
              title="Tua tới 5 giây"
              onClick={() => seekBy(5)}
            >
              +5s
            </button>

            <span className={styles.timeDisplay}>
              {formatTime(currentTime)} / {formatTime(effectiveDuration)}
            </span>
          </div>

          <div className={styles.rightControls}>
            <button
              type="button"
              className={styles.ctrlBtn}
              aria-label={muted || volume === 0 ? "Bật tiếng" : "Tắt tiếng"}
              title={muted || volume === 0 ? "Bật tiếng (M)" : "Tắt tiếng (M)"}
              onClick={toggleMute}
            >
              {muted || volume === 0 ? (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 5 6 9H3v6h3l5 4V5Z" />
                  <path d="m22 9-6 6M16 9l6 6" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 5 6 9H3v6h3l5 4V5Z" />
                  <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />
                </svg>
              )}
            </button>

            <div
              ref={volumeTrackRef}
              className={styles.volumeTrack}
              role="slider"
              aria-label="Âm lượng"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(effectiveVolume * 100)}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture?.(event.pointerId);
                applyVolumePointer(event.clientX);
              }}
              onPointerMove={(event) => {
                if (event.buttons !== 1) return;
                applyVolumePointer(event.clientX);
              }}
            >
              <div className={styles.volumeRail}>
                <div className={styles.volumeFill} style={{ width: `${effectiveVolume * 100}%` }} />
              </div>
            </div>

            <button
              type="button"
              className={styles.ctrlTextBtn}
              aria-label={`Tốc độ phát ${playbackRate}x`}
              title="Đổi tốc độ phát"
              onClick={cyclePlaybackRate}
            >
              {playbackRate}x
            </button>

            <button
              type="button"
              className={styles.ctrlBtn}
              aria-label={isFullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
              title={isFullscreen ? "Thoát toàn màn hình (F)" : "Toàn màn hình (F)"}
              onClick={toggleFullscreen}
            >
              {isFullscreen ? (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 4v5H4M15 4v5h5M15 20v-5h5M9 20v-5H4" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
