'use client';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCcw, X, Check } from 'lucide-react';
import { api } from '@/lib/client';
import { refreshDiscoveryAfterMove } from '@/lib/discovery-cache';
export type UndoNotice = { token: string; label: string; expiresAt: number };
export function UndoToast() {
  const client = useQueryClient();
  const [notice, setNotice] = useState<
    (UndoNotice & { busy?: boolean; error?: string; done?: boolean }) | null
  >(null);
  useEffect(() => {
    const show = (event: Event) =>
      setNotice((event as CustomEvent<UndoNotice>).detail);
    const clear = () => setNotice(null);
    window.addEventListener('vault-undo', show);
    window.addEventListener('vault-privacy-lock', clear);
    return () => {
      window.removeEventListener('vault-undo', show);
      window.removeEventListener('vault-privacy-lock', clear);
    };
  }, []);
  useEffect(() => {
    if (!notice || notice.busy) return;
    const timer = setTimeout(
      () => setNotice(null),
      notice.done
        ? 2500
        : notice.error
          ? 6000
          : Math.max(0, notice.expiresAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [notice]);
  async function undo() {
    if (!notice || notice.busy || notice.error) return;
    setNotice({ ...notice, busy: true });
    try {
      await api('/api/files/undo', { token: notice.token });
      await refreshDiscoveryAfterMove(client);
      await Promise.all(
        ['file-details', 'pdf', 'folder-details'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
      setNotice({ ...notice, busy: false, done: true });
    } catch (error) {
      setNotice({
        ...notice,
        busy: false,
        error: error instanceof Error ? error.message : 'Undo failed.',
      });
    }
  }
  if (!notice) return null;
  return (
    <div className="undo-toast" role="status" aria-live="polite">
      <span className="undo-toast-icon">
        {notice.done ? <Check size={17} /> : <RotateCcw size={17} />}
      </span>
      <span>
        {notice.error ?? (notice.done ? 'Action undone' : notice.label)}
      </span>
      {!notice.done && !notice.error && (
        <button
          className="undo-toast-action"
          onClick={() => void undo()}
          disabled={notice.busy}
        >
          {notice.busy ? 'Undoing...' : 'Undo'}
        </button>
      )}
      <button
        className="icon-btn"
        aria-label="Dismiss notification"
        onClick={() => setNotice(null)}
        disabled={notice.busy}
      >
        <X size={15} />
      </button>
    </div>
  );
}
