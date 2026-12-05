'use client';
import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LockKeyhole, LogOut } from 'lucide-react';
import { api, abortVaultRequests } from '@/lib/client';
import { Tooltip } from '@/components/ui/tooltip';
function coverWorkspace() {
  document.documentElement.dataset.vaultPrivacy = 'locked';
  window.dispatchEvent(new Event('vault-privacy-lock'));
  for (const media of document.querySelectorAll<HTMLMediaElement>(
    'video,audio',
  )) {
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
  for (const frame of document.querySelectorAll('iframe'))
    frame.src = 'about:blank';
  let cover = document.getElementById('vault-privacy-cover');
  if (!cover) {
    cover = document.createElement('div');
    cover.id = 'vault-privacy-cover';
    cover.setAttribute('role', 'alert');
    document.body.append(cover);
  }
  cover.replaceChildren();
  const title = document.createElement('h1');
  title.textContent = 'Locking your vault';
  const subtitle = document.createElement('p');
  subtitle.textContent = 'Your workspace is hidden.';
  cover.append(title, subtitle);
  return cover;
}
export function PrivacyLock({ onSignOut }: { onSignOut: () => void }) {
  const client = useQueryClient(),
    locking = useRef(false),
    channel = useRef<BroadcastChannel | null>(null);
  const { data } = useQuery({
    queryKey: ['vault-mode'],
    queryFn: () => api<{ mode: string }>('/api/vault'),
    staleTime: Infinity,
  });
  async function lock(action: 'lock' | 'sign-out' = 'lock') {
    if (locking.current) return;
    locking.current = true;
    const cover = coverWorkspace();
    abortVaultRequests();
    void client.cancelQueries();
    channel.current?.postMessage('locking');
    try {
      const response = await fetch(
        action === 'lock' ? '/api/vault' : '/api/auth/sign-out',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(action === 'lock' ? { action: 'lock' } : {}),
          keepalive: true,
        },
      );
      if (!response.ok && response.status !== 401) {
        const result = await response.json();
        throw new Error(result.error?.message ?? 'Could not lock the vault.');
      }
      channel.current?.postMessage('locked');
      client.clear();
      window.location.replace('/login');
    } catch (error) {
      locking.current = false;
      const message = document.createElement('p');
      message.textContent =
        error instanceof Error
          ? error.message
          : 'Lock request failed. Your workspace remains hidden.';
      const retry = document.createElement('button');
      retry.className = 'btn primary';
      retry.textContent = 'Retry lock';
      retry.onclick = () => void lock(action);
      cover.append(message, retry);
      retry.focus();
    }
  }
  useEffect(() => {
    if (data?.mode !== 'local') return;
    // Detect lock-all or session revocation on another device without extending
    // the vault inactivity timeout just by checking the session.
    const check = async () => {
      try {
        const response = await fetch('/api/vault?session=1', {
          cache: 'no-store',
        });
        if (response.status === 401) {
          coverWorkspace();
          abortVaultRequests();
          client.clear();
          window.location.replace('/login');
        }
      } catch {
        /* A sleeping laptop or a Wi-Fi interruption is retried. */
      }
    };
    const timer = setInterval(() => void check(), 5000);
    const visible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', visible);
    const bus =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel('vaultspace-privacy')
        : null;
    channel.current = bus;
    const hide = () => {
      coverWorkspace();
      abortVaultRequests();
      void client.cancelQueries();
    };
    if (bus)
      bus.onmessage = (event) => {
        if (event.data === 'locking') hide();
        if (event.data === 'locked') {
          hide();
          client.clear();
          window.location.replace('/login');
        }
      };
    const shortcut = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.code === 'KeyL' &&
        !event.repeat
      ) {
        event.preventDefault();
        void lock();
      }
    };
    window.addEventListener('keydown', shortcut, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('keydown', shortcut, true);
      bus?.close();
      channel.current = null;
    };
    // lock reads only stable query-client/ref values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.mode, client]);
  if (!data) return null;
  if (data.mode === 'cloud')
    return (
      <Tooltip label="Sign out">
        <button
          type="button"
          className="icon-btn"
          aria-label="Sign out"
          onClick={onSignOut}
        >
          <LogOut size={16} />
        </button>
      </Tooltip>
    );
  if (data.mode !== 'local') return null;
  return (
    <>
      <Tooltip label="Sign out this device">
        <button
          type="button"
          className="icon-btn"
          aria-label="Sign out this device"
          onClick={() => void lock('sign-out')}
        >
          <LogOut size={16} />
        </button>
      </Tooltip>
      <Tooltip label="Lock all devices · Ctrl / ⌘ + Shift + L">
        <button
          type="button"
          className="icon-btn"
          aria-label="Lock all devices"
          aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
          onClick={() => void lock()}
        >
          <LockKeyhole size={17} />
        </button>
      </Tooltip>
    </>
  );
}
