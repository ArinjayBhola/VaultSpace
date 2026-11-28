'use client';

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link2, LoaderCircle } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useFolderAuthorization } from '@/hooks/use-folder-authorization';
import { api } from '@/lib/client';

export function AddMediaLink({
  folderId = null,
  initialUrl,
  initialBookmarkOnly = false,
  label = 'Add media link',
  initialOpen = false,
  hideTrigger = false,
  onClose,
}: {
  folderId?: string | null;
  initialUrl?: string;
  initialBookmarkOnly?: boolean;
  label?: string;
  initialOpen?: boolean;
  hideTrigger?: boolean;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bookmarkOnly, setBookmarkOnly] = useState(false);
  const [warning, setWarning] = useState('');
  const [directMediaKind, setDirectMediaKind] = useState<
    'image' | 'video' | null
  >(null);
  const inFlight = useRef(false);
  const client = useQueryClient();
  const { authorize, prompt } = useFolderAuthorization();
  async function saveLink(
    asBookmark = bookmarkOnly,
    allowUnverifiedDirectMedia = false,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setWarning('');
    setDirectMediaKind(null);
    try {
      const result = await authorize(() =>
        api<
          | {
              requiresConfirmation: true;
              warning: string;
              directMediaKind?: 'image' | 'video';
            }
          | { success: true; kind: string }
        >('/api/files/import', {
          url: url.trim(),
          ...(name.trim() ? { name: name.trim() } : {}),
          folderId,
          bookmarkOnly: asBookmark,
          allowUnverifiedDirectMedia,
        }),
      );
      if ('requiresConfirmation' in result) {
        setWarning(result.warning);
        setDirectMediaKind(result.directMediaKind ?? null);
        return;
      }
      await Promise.all(
        ['files', 'analytics', 'activity', 'suggestions'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
      setOpen(false);
      onClose?.();
      setUrl('');
      setName('');
      setBookmarkOnly(false);
      setNotice(
        result.kind === 'bookmark'
          ? 'Bookmark saved.'
          : 'External media link saved.',
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not save this link.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            setError('');
            setNotice('');
            setWarning('');
            setDirectMediaKind(null);
            setBookmarkOnly(initialBookmarkOnly);
            if (initialUrl) setUrl(initialUrl);
            setOpen(true);
          }}
        >
          <Link2 size={16} /> {label}
        </button>
      )}
      {notice && (
        <span role="status" className="file-subtitle">
          {notice}
        </span>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!inFlight.current) {
            setOpen(value);
            if (!value) onClose?.();
          }
        }}
        title="Add a link"
        description="Save an image, video, or webpage link. Media loads from its original website. Nothing is uploaded to your cloud storage."
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveLink();
          }}
        >
          <label className="form-field">
            Image, video, or webpage URL
            <Input
              type="url"
              required
              maxLength={8192}
              placeholder="Paste a YouTube, Vimeo, image, or video link"
              value={url}
              disabled={busy}
              onChange={(event) => {
                setUrl(event.target.value);
                setWarning('');
                setDirectMediaKind(null);
              }}
            />
          </label>
          <label className="provider-enabled">
            <input
              type="checkbox"
              checked={bookmarkOnly}
              disabled={busy}
              onChange={(event) => {
                setBookmarkOnly(event.target.checked);
                setWarning('');
                setDirectMediaKind(null);
              }}
            />{' '}
            Just save the link — skip the preview
          </label>
          <label className="form-field">
            Name (optional)
            <Input
              maxLength={240}
              placeholder="Use the name from the link"
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <p className="file-subtitle">
            Detected images and videos appear in Gallery unless stored in a
            private folder. Bookmarks stay in your files and folders.
          </p>
          {warning && (
            <div
              className="notice"
              role="status"
              style={{ borderColor: '#d49b26' }}
            >
              {warning}
            </div>
          )}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p role="status">
              {bookmarkOnly ? 'Saving link…' : 'Checking and saving your link…'}
            </p>
          )}
          <div className="dialog-actions" style={{ flexWrap: 'wrap' }}>
            {warning && directMediaKind && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void saveLink(true)}
              >
                Save as bookmark
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type={warning ? 'button' : 'submit'}
              className="btn primary"
              disabled={busy || !url.trim()}
              onClick={
                warning
                  ? () => {
                      if (directMediaKind) void saveLink(false, true);
                      else void saveLink(true);
                    }
                  : undefined
              }
            >
              {busy ? (
                <LoaderCircle size={15} className="vault-spinner" />
              ) : (
                <Link2 size={15} />
              )}
              {busy
                ? 'Saving…'
                : warning
                  ? directMediaKind
                    ? `Save as ${directMediaKind} anyway`
                    : 'Save link anyway'
                  : 'Save link'}
            </button>
          </div>
        </form>
      </Dialog>
      {prompt}
    </>
  );
}
