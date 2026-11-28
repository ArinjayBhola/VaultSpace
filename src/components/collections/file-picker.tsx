/* eslint-disable @next/next/no-img-element -- Authenticated thumbnails use the private browser cache. */
'use client';

import dynamic from 'next/dynamic';
import { Tooltip } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/dialog';
import { thumbnailUrl } from '@/lib/file-content-url';
import { rasterTypes, isGalleryVideo } from '@/lib/file-types';
import { QUERY_STALE_TIME } from '@/lib/cache-policy';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Search,
  ChevronLeft,
  ChevronRight,
  FileText,
  ImageIcon,
  Eye,
} from 'lucide-react';
import { api, bytes, ApiClientError } from '@/lib/client';
import type { FileResponse, VaultFile } from '@/types';

const MediaLightbox = dynamic(() =>
  import('@/components/files/image-lightbox').then(
    (module) => module.MediaLightbox,
  ),
);
const ContentPreview = dynamic(() =>
  import('@/components/files/content-preview').then(
    (module) => module.ContentPreview,
  ),
);
export function CollectionFilePicker({
  collectionId,
  onDone,
}: {
  collectionId: string;
  onDone: () => void;
}) {
  return (
    <ExistingFilePicker
      onSave={(ids) =>
        api('/api/files', {
          operation: 'collection-membership',
          collectionId,
          ids,
        })
      }
      onDone={onDone}
    />
  );
}

export function FolderFilePicker(props: {
  folderId: string;
  onSave: (ids: string[]) => Promise<unknown>;
  onDone: () => void;
}) {
  return <ExistingFilePicker {...props} />;
}

function ExistingFilePicker({
  folderId,
  onSave,
  onDone,
}: {
  folderId?: string;
  onSave: (ids: string[]) => Promise<unknown>;
  onDone: () => void;
}) {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<VaultFile | null>(null);
  const client = useQueryClient();
  const previewVideo = preview
    ? isGalleryVideo(preview.originalFilename, preview.mimeType)
    : false;
  const {
    data,
    isPending,
    error: loadError,
  } = useQuery({
    queryKey: [
      'files',
      'existing-picker',
      folderId ? 'unfiled' : 'all',
      folderId ?? null,
      page,
      search,
    ],
    staleTime: QUERY_STALE_TIME,
    refetchOnMount: folderId ? 'always' : true,
    queryFn: ({ signal }) =>
      api<FileResponse>(
        `/api/files?view=${folderId ? 'root' : 'all'}&limit=12&page=${page}&q=${encodeURIComponent(search)}`,
        undefined,
        'GET',
        signal,
      ),
  });
  async function save() {
    setBusy(true);
    setError('');
    try {
      await onSave(ids);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add files.');
      if (
        folderId &&
        e instanceof ApiClientError &&
        e.code === 'FILE_ALREADY_FILED'
      ) {
        setIds([]);
        await client.invalidateQueries({
          queryKey: ['files', 'existing-picker'],
        });
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="existing-file-picker">
      <div className="existing-file-picker-actions">
        <span className="muted" role="status">
          {ids.length} selected
        </span>
        <button
          type="button"
          className="btn primary"
          disabled={!ids.length || busy}
          onClick={() => void save()}
        >
          {busy
            ? folderId
              ? 'Moving…'
              : 'Adding…'
            : folderId
              ? 'Move selected'
              : 'Add selected'}
        </button>
      </div>
      <form
        style={{ display: 'flex', gap: 8, margin: '12px 0' }}
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(q);
          setPage(1);
        }}
      >
        <Input
          aria-label="Find existing files"
          placeholder="Search existing files…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ flex: 1, minWidth: 0 }}
        />
        <Tooltip label="Search existing files">
          <button className="btn" aria-label="Search existing files">
            <Search size={16} />
          </button>
        </Tooltip>
      </form>
      {loadError && (
        <p role="alert" className="notice error">
          {loadError.message}
        </p>
      )}
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      <div className="card">
        {isPending ? (
          <p className="muted" style={{ padding: 15 }}>
            Loading your files…
          </p>
        ) : data?.files.length ? (
          data.files.map((file) => (
            <div
              key={file.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: 12,
                borderBottom: '1px solid var(--border)',
                fontSize: 'max(9px, calc(13.5px * var(--vault-font-scale, 1)))',
              }}
            >
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  minWidth: 0,
                  flex: 1,
                }}
              >
                <Input
                  type="checkbox"
                  aria-label={`Select ${file.displayName}`}
                  disabled={busy}
                  checked={ids.includes(file.id)}
                  onChange={(e) => {
                    if (e.target.checked && ids.length >= 100) {
                      setError('Select up to 100 files at a time.');
                      return;
                    }
                    setIds((previous) =>
                      e.target.checked
                        ? [...previous, file.id]
                        : previous.filter((id) => id !== file.id),
                    );
                  }}
                />
                {file.hasThumbnail ? (
                  <PickerThumbnail file={file} />
                ) : file.mimeType === 'application/pdf' ? (
                  <FileText size={17} color="#e38579" />
                ) : (
                  <ImageIcon size={17} color="#7aa4d5" />
                )}
                <span
                  style={{
                    minWidth: 0,
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {file.displayName}
                </span>
              </label>
              <span className="muted">
                {file.externalMedia ? 'Link' : bytes(file.sizeBytes)}
              </span>
              <Tooltip label={`Preview ${file.displayName}`}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Preview ${file.displayName}`}
                  disabled={busy}
                  onClick={() => setPreview(file)}
                >
                  <Eye size={17} />
                </button>
              </Tooltip>
            </div>
          ))
        ) : (
          <div className="empty">
            <p>
              {folderId
                ? 'No matching files without a folder.'
                : 'No matching files. Upload files into My files first.'}
            </p>
          </div>
        )}
      </div>
      <div className="pagination">
        <span>
          Page {page} of {Math.max(1, Math.ceil((data?.count ?? 0) / 12))}
        </span>
        <div>
          <Tooltip label="Previous files">
            <button
              type="button"
              className="icon-btn"
              aria-label="Previous files"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft size={16} />
            </button>
          </Tooltip>
          <Tooltip label="Next files">
            <button
              type="button"
              className="icon-btn"
              aria-label="Next files"
              disabled={page * 12 >= (data?.count ?? 0)}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </Tooltip>
        </div>
      </div>
      {preview &&
        (rasterTypes.includes(preview.mimeType) || previewVideo ? (
          <MediaLightbox
            url={`/api/files/${preview.id}/content${previewVideo ? '?media=1' : ''}`}
            name={preview.displayName}
            video={previewVideo}
            mimeType={preview.mimeType}
            downloadUrl={`/api/files/${preview.id}/download`}
            onClose={() => setPreview(null)}
          />
        ) : (
          <Dialog
            open
            title={preview.displayName}
            description="File preview. Close to return to your selection."
            onOpenChange={(open) => {
              if (!open) setPreview(null);
            }}
          >
            <ContentPreview
              key={preview.id}
              url={`/api/files/${preview.id}/content`}
              name={preview.displayName}
              mimeType={preview.mimeType}
              size={preview.sizeBytes}
            />
          </Dialog>
        ))}
    </div>
  );
}

function PickerThumbnail({ file }: { file: VaultFile }) {
  const source = thumbnailUrl(file);
  const [failedSource, setFailedSource] = useState('');
  return source === failedSource ? (
    <ImageIcon size={17} color="#7aa4d5" />
  ) : (
    <img
      src={source}
      alt=""
      loading="lazy"
      decoding="async"
      width={32}
      height={32}
      style={{ objectFit: 'cover', borderRadius: 5, flexShrink: 0 }}
      onError={() => setFailedSource(source)}
    />
  );
}
