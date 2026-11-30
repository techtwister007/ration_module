import { Pause, Play } from "@phosphor-icons/react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";

/* ----------------------------------------------------------------------------
 * A small common interface over <video> and the YouTube IFrame player so the
 * editor can play/seek/loop a clip window regardless of the source.
 * ------------------------------------------------------------------------- */
export interface PlayerHandle {
  play(): void;
  pause(): void;
  seek(t: number): void;
  time(): number;
  playing(): boolean;
}

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(t: number, allow: boolean): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  destroy(): void;
}

declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, opts: unknown) => YTPlayer; PlayerState: { PLAYING: number } };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytLoading: Promise<void> | null = null;
function loadYT(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (!ytLoading) {
    ytLoading = new Promise((resolve) => {
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prev?.();
        resolve();
      };
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(s);
    });
  }
  return ytLoading;
}

export const YouTubePlayer = forwardRef<PlayerHandle, { videoId: string; start: number; className?: string; onReady?: () => void }>(
  function YouTubePlayer({ videoId, start, className, onReady }, ref) {
    const host = useRef<HTMLDivElement>(null);
    const player = useRef<YTPlayer | null>(null);
    useImperativeHandle(ref, () => ({
      play: () => player.current?.playVideo(),
      pause: () => player.current?.pauseVideo(),
      seek: (t) => player.current?.seekTo(t, true),
      time: () => player.current?.getCurrentTime?.() ?? 0,
      playing: () => player.current?.getPlayerState?.() === 1,
    }));
    useEffect(() => {
      let dead = false;
      loadYT().then(() => {
        if (dead || !host.current || !window.YT) return;
        const el = document.createElement("div");
        host.current.innerHTML = "";
        host.current.appendChild(el);
        player.current = new window.YT.Player(el, {
          videoId,
          width: "100%",
          height: "100%",
          playerVars: { start: Math.floor(start), playsinline: 1, rel: 0, modestbranding: 1 },
          events: { onReady: () => onReady?.() },
        });
      });
      return () => {
        dead = true;
        player.current?.destroy();
        player.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [videoId]);
    return <div ref={host} className={className} />;
  },
);

export const VideoPlayer = forwardRef<
  PlayerHandle,
  { src: string; className?: string; style?: React.CSSProperties; poster?: string; muted?: boolean }
>(function VideoPlayer({ src, className, style, poster, muted }, ref) {
  const v = useRef<HTMLVideoElement>(null);
  useImperativeHandle(ref, () => ({
    play: () => void v.current?.play().catch(() => undefined),
    pause: () => v.current?.pause(),
    seek: (t) => {
      if (v.current) v.current.currentTime = t;
    },
    time: () => v.current?.currentTime ?? 0,
    playing: () => !!v.current && !v.current.paused,
  }));
  return (
    <video
      ref={v}
      src={src}
      poster={poster}
      className={className}
      style={style}
      playsInline
      preload="metadata"
      muted={muted}
    />
  );
});

/** Drives a PlayerHandle inside [start,end] with looping; reports relative time. */
export function useClipClock(handle: React.RefObject<PlayerHandle | null>, start: number, end: number, skip: [number, number][] = []) {
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const raf = useRef(0);
  const tick = useCallback(() => {
    const h = handle.current;
    if (h) {
      const now = h.time();
      if (now >= end - 0.05 || now < start - 1) {
        if (h.playing()) h.seek(start);
      } else if (h.playing()) {
        const cut = skip.find(([a, b]) => now >= a && now < b - 0.03);
        if (cut) h.seek(cut[1]);
      }
      setT(Math.max(0, now - start));
      setPlaying(h.playing());
    }
    raf.current = requestAnimationFrame(tick);
  }, [handle, start, end, skip]);
  useEffect(() => {
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [tick]);
  const toggle = useCallback(() => {
    const h = handle.current;
    if (!h) return;
    if (h.playing()) h.pause();
    else {
      const now = h.time();
      if (now < start || now >= end - 0.1) h.seek(start);
      h.play();
    }
  }, [handle, start, end]);
  const seekRel = useCallback((rel: number) => handle.current?.seek(start + rel), [handle, start]);
  return { t, playing, toggle, seekRel };
}

export function PlayButton({ playing, onClick, className }: { playing: boolean; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={playing ? "Pause" : "Play"}
      className={`flex h-11 w-11 items-center justify-center rounded-full bg-white text-black shadow-lg transition active:scale-95 ${className ?? ""}`}
    >
      {playing ? <Pause weight="fill" className="h-5 w-5" /> : <Play weight="fill" className="ml-0.5 h-5 w-5" />}
    </button>
  );
}
