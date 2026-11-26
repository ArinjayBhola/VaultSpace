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
  label = 'Add media link',
}: {
  folderId?: string | null;
  initialUrl?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const client = useQueryClient();
  const { authorize, prompt } = useFolderAuthorization();
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setError('');
          setNotice('');
          if (initialUrl) setUrl(initialUrl);
          setOpen(true);
        }}
      >
        <Link2 size={16} /> {label}
      </button>
      {notice && (
        <span role="status" className="file-subtitle">
          {notice}
        </span>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!inFlight.current) setOpen(value);
        }}
        title="Add image or video from a link"
        description="Paste an image, video, or media webpage link. Direct files are saved privately; hosted videos play through their provider. Folder and gallery privacy rules apply to both."
      >
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (inFlight.current) return;
            inFlight.current = true;
            setBusy(true);
            setError('');
            try {
              const result = await authorize(() =>
                api<{ kind: 'embed' | 'file' }>('/api/files/import', {
                  url: url.trim(),
                  ...(name.trim() ? { name: name.trim() } : {}),
                  folderId,
                }),
              );
              window.dispatchEvent(new Event('vault-operations'));
              await Promise.all(
                ['files', 'analytics', 'activity', 'suggestions'].map((key) =>
                  client.invalidateQueries({ queryKey: [key] }),
                ),
              );
              setOpen(false);
              setUrl('');
              setName('');
              setNotice(
                result.kind === 'embed' ? 'Video linked.' : 'Media saved.',
              );
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : 'Could not add this media.',
              );
            } finally {
              inFlight.current = false;
              setBusy(false);
            }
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
              onChange={(event) => setUrl(event.target.value)}
            />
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
            Just paste the link. We detect the website automatically—no provider
            setup is needed for supported links.
          </p>
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p role="status">
              Checking the link and saving media. Keep this window open.
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || !url.trim()}
            >
              {busy ? (
                <LoaderCircle size={15} className="vault-spinner" />
              ) : (
                <Link2 size={15} />
              )}
              {busy ? 'Adding media…' : 'Add media'}
            </button>
          </div>
        </form>
      </Dialog>
      {prompt}
    </>
  );
}
