/* eslint-disable @next/next/no-img-element -- Folder covers use authenticated private content URLs. */
'use client';
import { useState } from 'react';
import { Folder } from 'lucide-react';
import { thumbnailUrl } from '@/lib/file-content-url';
import type { VaultFolder } from '@/types';

export function FolderCover({
  folder,
  size = 48,
}: {
  folder: VaultFolder;
  size?: number;
}) {
  const [failed, setFailed] = useState('');
  const source =
    folder.coverFile && !folder.locked ? thumbnailUrl(folder.coverFile) : '';
  return (
    <span
      className="folder-cover"
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        borderRadius: 9,
      }}
    >
      {source && source !== failed ? (
        <img
          src={source}
          alt=""
          data-folder-cover={folder.coverFile!.id}
          width={size}
          height={size}
          loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          onError={() => setFailed(source)}
        />
      ) : (
        <Folder size={30} color="#e5ad43" fill="#fce7b5" strokeWidth={1.5} />
      )}
    </span>
  );
}
