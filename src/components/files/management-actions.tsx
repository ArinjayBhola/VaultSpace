'use client';

import dynamic from 'next/dynamic';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  FolderInput,
  FolderOutput,
  LoaderCircle,
  Trash2,
  MoreHorizontal,
  ChevronDown,
} from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Dialog } from '@/components/ui/dialog';
import { useFolderAuthorization } from '@/hooks/use-folder-authorization';
import { api } from '@/lib/client';
import { refreshDiscoveryAfterMove } from '@/lib/discovery-cache';
import type { VaultFile } from '@/types';

const FolderPicker = dynamic(() =>
  import('@/components/folders/picker').then((module) => module.FolderPicker),
);

export function FileManagementActions({
  file,
}: {
  file: Pick<VaultFile, 'id' | 'displayName' | 'folderId' | 'processingStatus'>;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const { authorize, prompt } = useFolderAuthorization();
  const [action, setAction] = useState<'move' | 'trash' | null>(null);
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const submitting = useRef(false);
  const disabled = busy || file.processingStatus === 'deleting';

  function open(next: 'move' | 'trash') {
    setError('');
    setNotice('');
    setDestination(file.folderId ?? '');
    setAction(next);
  }
  async function apply(next: 'move' | 'trash', folderId: string | null = null) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await authorize(() =>
        api('/api/files', {
          operation: 'bulk',
          ids: [file.id],
          action: next,
          ...(next === 'move' ? { folderId } : {}),
        }),
      );
      await refreshDiscoveryAfterMove(client);
      if (next === 'trash') {
        // Do not refetch the file after trashing: the detail endpoint excludes it.
        await Promise.all([
          client.cancelQueries({ queryKey: ['file-details', file.id] }),
          client.cancelQueries({ queryKey: ['pdf', file.id] }),
        ]);
        client.removeQueries({ queryKey: ['file-details', file.id] });
        client.removeQueries({ queryKey: ['pdf', file.id] });
        router.replace('/trash');
      } else {
        await Promise.all([
          client.invalidateQueries({ queryKey: ['file-details', file.id] }),
          client.invalidateQueries({ queryKey: ['pdf', file.id] }),
        ]);
        setNotice(
          folderId
            ? 'File moved to the selected folder.'
            : 'File returned to My files.',
        );
      }
      setAction(null);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not update this file.',
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Menu.Root>
        <Menu.Trigger asChild>
          <button
            type="button"
            className="btn"
            disabled={disabled}
            aria-label={`Actions for ${file.displayName}`}
          >
            <MoreHorizontal size={16} /> Actions <ChevronDown size={14} />
          </button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            className="menu-content"
            align="end"
            sideOffset={5}
            collisionPadding={12}
          >
            <Menu.Item className="menu-item" onSelect={() => open('move')}>
              <FolderInput size={16} /> Move to folder
            </Menu.Item>
            {file.folderId && (
              <Menu.Item
                className="menu-item"
                onSelect={() => void apply('move')}
              >
                <FolderOutput size={16} /> Remove from folder
              </Menu.Item>
            )}
            <Menu.Item
              className="menu-item danger"
              onSelect={() => open('trash')}
            >
              <Trash2 size={16} /> Move to trash
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {notice && (
        <span role="status" className="muted file-action-feedback">
          {notice}
        </span>
      )}
      {error && !action && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <Dialog
        open={action !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setAction(null);
        }}
        title={action === 'trash' ? 'Move file to trash?' : 'Move file'}
        description={
          action === 'trash'
            ? 'You can restore this file from Trash before automatic deletion.'
            : 'Choose a destination folder, or select My files to remove the file from its current folder.'
        }
      >
        <p style={{ overflowWrap: 'anywhere' }}>{file.displayName}</p>
        {action === 'move' && (
          <FolderPicker
            key={file.id + (file.folderId ?? '')}
            value={destination}
            onChange={setDestination}
          />
        )}
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setAction(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className={action === 'trash' ? 'btn danger' : 'btn primary'}
            disabled={
              busy ||
              (action === 'move' && (destination || null) === file.folderId)
            }
            onClick={() => {
              if (action) void apply(action, destination || null);
            }}
          >
            {busy && <LoaderCircle size={16} className="vault-spinner" />}
            {busy
              ? 'Saving…'
              : action === 'trash'
                ? 'Move to trash'
                : 'Move file'}
          </button>
        </div>
      </Dialog>
      {prompt}
    </>
  );
}
