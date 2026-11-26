'use client';

import { useState } from 'react';
import { Copy, ExternalLink, Link2 } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export function SourceLink({ url }: { url?: string | null }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  if (!url) return null;
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          setMessage('');
          setOpen(true);
        }}
      >
        <Link2 size={15} /> View source URL
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Source URL"
        description="The original link used to add this media. Hosted videos play through their provider; imported files have a saved copy."
      >
        <label className="form-field">
          Original image or video URL
          <Input
            value={url}
            readOnly
            onFocus={(event) => event.target.select()}
          />
        </label>
        <div className="dialog-actions">
          <a
            className="btn"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            <ExternalLink size={15} /> Open URL
          </a>
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url);
                setMessage('Link copied.');
              } catch {
                setMessage(
                  'Could not copy automatically. Select the URL above and copy it.',
                );
              }
            }}
          >
            <Copy size={15} /> Copy link
          </button>
        </div>
        {message && <p role="status">{message}</p>}
      </Dialog>
    </>
  );
}
