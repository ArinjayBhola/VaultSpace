'use client';

export function LinkedVideoPreview({
  url,
  name,
}: {
  url: string;
  name: string;
}) {
  return (
    <iframe
      key={url}
      src={url}
      title={name}
      allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
      allowFullScreen
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="strict-origin-when-cross-origin"
      style={{
        display: 'block',
        border: 0,
        width: '100%',
        height: 'clamp(260px, 60vh, 720px)',
        background: '#080d17',
      }}
    />
  );
}
