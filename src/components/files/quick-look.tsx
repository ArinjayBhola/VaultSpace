'use client';
import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Download,
  Eye,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import type { VaultFile } from '@/types';
import { bytes } from '@/lib/client';
const ContentPreview = dynamic(
  () => import('./content-preview').then((module) => module.ContentPreview),
  {
    ssr: false,
    loading: () => (
      <div className="quick-look-loading" role="status">
        Loading preview...
      </div>
    ),
  },
);
export function useQuickLook(
  files: VaultFile[],
  selected: string[],
  disabled = false,
) {
  const [id, setId] = useState<string | null>(null),
    previousFocus = useRef<HTMLElement | null>(null);
  const index = files.findIndex((file) => file.id === id),
    file = files[index];
  function open(file: VaultFile) {
    previousFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setId(file.id);
  }
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (
        disabled ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          'textarea,select,[contenteditable="true"],input:not([type="checkbox"]),[role="combobox"],[role="menu"]',
        )
      )
        return;
      if (file) {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          const next = files[index + (event.key === 'ArrowLeft' ? -1 : 1)];
          if (next) setId(next.id);
        } else if (event.code === 'Space' && !target?.closest('button,a')) {
          event.preventDefault();
          setId(null);
        }
        return;
      }
      if (
        event.code !== 'Space' ||
        event.repeat ||
        document.querySelector('[role="dialog"],[role="menu"]')
      )
        return;
      const row = target?.closest<HTMLElement>('[data-file-id]');
      if (
        target?.closest('button,a') &&
        !target.closest('[data-quick-look]') &&
        !target.closest('button[aria-label^="Open "]')
      )
        return;
      const candidate = files.find(
        (item) => item.id === (row?.dataset.fileId ?? selected[0]),
      );
      if (candidate) {
        event.preventDefault();
        open(candidate);
      }
    }
    const clear = () => setId(null);
    window.addEventListener('keydown', key);
    window.addEventListener('vault-privacy-lock', clear);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('vault-privacy-lock', clear);
    };
  }, [files, selected, disabled, file, index]);
  const preview =
    file && !disabled ? (
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value) setId(null);
        }}
        onCloseFocus={() => previousFocus.current?.focus()}
        title={file.displayName}
        description={`${index + 1} of ${files.length} · ${bytes(file.sizeBytes)} · Use arrow keys to browse, Escape to close.`}
        className="quick-look"
      >
        <div className="quick-look-toolbar">
          <span className="quick-look-label">
            <Eye size={15} /> Quick Look
          </span>
          <div className="quick-look-actions">
            <Link
              className="btn"
              href={
                file.mimeType === 'application/pdf'
                  ? `/documents/${file.id}`
                  : `/files/${file.id}`
              }
            >
              <ArrowUpRight size={15} /> Open file
            </Link>
            <a
              className="icon-btn"
              href={`/api/files/${file.id}/download`}
              aria-label="Download original"
            >
              <Download size={17} />
            </a>
          </div>
        </div>
        <div className="quick-look-stage" key={file.id}>
          <ContentPreview
            url={`/api/files/${file.id}/content${file.mimeType.startsWith('video/') ? '?media=1' : ''}`}
            name={file.displayName}
            mimeType={file.mimeType}
            size={file.sizeBytes}
          />
        </div>
        <div className="quick-look-navigation">
          <button
            type="button"
            className="btn"
            aria-label="Previous file"
            disabled={index <= 0}
            onClick={() => setId(files[index - 1].id)}
          >
            <ArrowLeft size={16} /> Previous
          </button>
          <span>
            {index + 1} / {files.length}
          </span>
          <button
            type="button"
            className="btn"
            aria-label="Next file"
            disabled={index >= files.length - 1}
            onClick={() => setId(files[index + 1].id)}
          >
            Next <ArrowRight size={16} />
          </button>
        </div>
      </Dialog>
    ) : null;
  return { preview, open };
}
