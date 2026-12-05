/* eslint-disable @next/next/no-img-element -- Image choices use authenticated private thumbnails. */
'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Folder, LoaderCircle } from 'lucide-react';
import { api } from '@/lib/client';
import { thumbnailUrl } from '@/lib/file-content-url';
import type { FileResponse } from '@/types';

export function FolderCoverPicker({
  folder,
  onSave,
  onDone,
}: {
  folder: NonNullable<FileResponse['currentFolder']>;
  onSave: (fileId: string | null) => Promise<unknown>;
  onDone: () => void;
}) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(
    folder.coverFile?.id ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const {
    data,
    error: loadError,
    isPending,
    refetch,
  } = useQuery({
    queryKey: ['folder-cover-picker', folder.id, page],
    queryFn: ({ signal }) =>
      api<FileResponse>(
        `/api/files?folder=${folder.id}&view=root&type=images&limit=30&folderLimit=1&page=${page}`,
        undefined,
        'GET',
        signal,
      ),
  });
  const changed =
    selected !== (folder.coverFile?.id ?? null) ||
    (selected === null && folder.hasCustomCover);
  async function save() {
    if (busy || !changed) return;
    setBusy(true);
    setError('');
    try {
      await onSave(selected);
      onDone();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not save the folder cover.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="folder-cover-picker">
      <div className="folder-cover-picker-body">
        <p>
          Choose an image already inside <strong>{folder.name}</strong>. The
          original stays in this folder.
        </p>
        {(error || loadError) && (
          <p className="notice error" role="alert">
            {error || loadError?.message}
            {loadError && (
              <button
                className="btn"
                type="button"
                onClick={() => void refetch()}
              >
                Retry
              </button>
            )}
          </p>
        )}
        {data?.lockedFolder ? (
          <p className="notice">
            Close this dialog and unlock the folder before changing its cover.
          </p>
        ) : (
          <>
            <fieldset
              disabled={busy}
              style={{ border: 0, padding: 0, margin: '16px 0' }}
            >
              <legend className="muted">Folder cover</legend>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '12px 0',
                }}
              >
                <input
                  type="radio"
                  name="folder-cover-image"
                  checked={selected === null}
                  onChange={() => setSelected(null)}
                />
                <Folder size={22} />
                Use folder icon
              </label>
              {isPending ? (
                <p role="status">
                  <LoaderCircle size={16} className="vault-spinner" /> Loading
                  images…
                </p>
              ) : data?.files.length ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      'repeat(auto-fill, minmax(120px, 1fr))',
                    gap: 12,
                    padding: 2,
                  }}
                >
                  {data.files.map((file) => (
                    <label
                      key={file.id}
                      className="card"
                      style={{
                        padding: 8,
                        minWidth: 0,
                        cursor: 'pointer',
                        borderColor:
                          selected === file.id ? 'var(--blue)' : undefined,
                      }}
                    >
                      <img
                        src={thumbnailUrl(file)}
                        alt=""
                        loading="lazy"
                        style={{
                          width: '100%',
                          aspectRatio: '1',
                          objectFit: 'cover',
                          borderRadius: 6,
                        }}
                      />
                      <span
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          marginTop: 8,
                        }}
                      >
                        <input
                          type="radio"
                          name="folder-cover-image"
                          aria-label={`Use ${file.displayName} as folder cover`}
                          checked={selected === file.id}
                          onChange={() => setSelected(file.id)}
                        />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontSize: 12,
                          }}
                        >
                          {file.displayName}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                !loadError && (
                  <p className="muted">
                    No images in this folder yet. Add an image or an image link
                    first.
                  </p>
                )
              )}
            </fieldset>
            {data && data.count > 30 && (
              <div className="pagination">
                <button
                  type="button"
                  className="btn"
                  disabled={page <= 1 || busy}
                  onClick={() => setPage((value) => value - 1)}
                >
                  Previous images
                </button>
                <span>
                  Page {page} of {Math.ceil(data.count / 30)}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={page * 30 >= data.count || busy}
                  onClick={() => setPage((value) => value + 1)}
                >
                  More images
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="dialog-actions folder-cover-picker-actions">
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={
            busy ||
            !changed ||
            isPending ||
            Boolean(loadError) ||
            Boolean(data?.lockedFolder)
          }
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save cover'}
        </button>
      </div>
    </div>
  );
}
