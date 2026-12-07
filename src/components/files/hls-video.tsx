'use client';
import { useEffect, useRef } from 'react';
import Hls from 'hls.js';

export function HlsVideo({
  src,
  name,
  onMetadata,
  onError,
}: {
  src: string;
  name: string;
  onMetadata: (width: number, height: number) => void;
  onError: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const callbacks = useRef({ onMetadata, onError });
  callbacks.current = { onMetadata, onError };
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (element.canPlayType('application/vnd.apple.mpegurl')) {
      element.src = src;
      element.load();
    } else if (Hls.isSupported()) {
      const player = new Hls({ enableWorker: true });
      player.loadSource(src);
      player.attachMedia(element);
      player.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) callbacks.current.onError();
      });
      return () => {
        player.destroy();
        element.removeAttribute('src');
        element.load();
      };
    } else {
      callbacks.current.onError();
    }
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [src]);
  return (
    <video
      ref={video}
      controls
      playsInline
      preload="metadata"
      aria-label={name}
      onLoadedMetadata={(event) => {
        const current = event.currentTarget;
        if (current.videoWidth && current.videoHeight)
          callbacks.current.onMetadata(current.videoWidth, current.videoHeight);
      }}
      onError={() => callbacks.current.onError()}
    />
  );
}
