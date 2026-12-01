'use client';
/* eslint-disable @next/next/no-location-assign-relative-destination -- Full navigation discards decrypted client state on lock and reset. */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/client';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
export type ModeStatus = {
  mode: 'cloud' | 'local';
  source: string;
  forced: boolean;
  initialized: boolean;
  unlocked: boolean;
  active?: 'cloud' | 'local';
  mismatch: boolean;
  canInitializeLocal?: boolean;
  transition?: {
    from: 'cloud' | 'local';
    to: 'cloud' | 'local';
    notBefore: number;
  };
};
export function StorageModeSettings() {
  const { data, error } = useQuery({
    queryKey: ['vault-mode'],
    queryFn: () => api<ModeStatus>('/api/vault'),
  });
  const [step, setStep] = useState(0),
    [phrase, setPhrase] = useState(''),
    [password, setPassword] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const client = useQueryClient();
  async function change() {
    if (!data) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await api<{
        pending: boolean;
        redirect?: string;
        message?: string;
      }>('/api/vault', {
        action: 'switch',
        target:
          data.transition?.to ?? (data.mode === 'cloud' ? 'local' : 'cloud'),
        acknowledged: true,
        confirmation: phrase,
        password,
      });
      setPassword('');
      client.clear();
      if (result.pending) window.location.assign('/login');
      else window.location.assign(result.redirect ?? '/login');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Reset failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card settings-section">
      <h2>Storage mode</h2>
      {error && (
        <p role="alert" className="notice error">
          {error.message}
        </p>
      )}
      {data && (
        <>
          <p>
            <strong>
              {data.mode === 'local' ? 'Local mode' : 'Cloud mode'}
            </strong>{' '}
            · Selected by {data.source}.
          </p>
          <p>
            {data.mode === 'local'
              ? 'SQLCipher database and AES-256-GCM encrypted files on this computer. The master password is required after locking or restarting. Saved links are encrypted locally; previews load from the original website. Share links work only on this computer while the vault is unlocked.'
              : 'Neon PostgreSQL and private Cloudflare R2 storage.'}
          </p>
          {data.forced ? (
            <p className="notice">
              This deployment requires Cloud mode. Local mode is unavailable.
            </p>
          ) : (
            <>
              <p className="notice error">
                Changing mode permanently deletes your current account, files,
                thumbnails, folders, annotations, shares, and settings. Nothing
                is migrated. You must set up a new account afterward.
              </p>
              <button
                className="btn danger"
                onClick={() => {
                  setStep(1);
                  setPhrase('');
                  setPassword('');
                  setMessage('');
                }}
              >
                Switch to {data.mode === 'cloud' ? 'Local' : 'Cloud'} mode…
              </button>
            </>
          )}
          {data.mode === 'local' && (
            <button
              className="btn"
              style={{ marginLeft: 8 }}
              onClick={async () => {
                try {
                  await api('/api/vault', { action: 'lock' });
                  client.clear();
                  window.location.assign('/login');
                } catch (error) {
                  setMessage(
                    error instanceof Error
                      ? error.message
                      : 'Could not lock vault.',
                  );
                }
              }}
            >
              Lock vault
            </button>
          )}
        </>
      )}
      {message && (
        <p className="notice error" role="alert">
          {message}
        </p>
      )}
      <Dialog
        open={step > 0}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setStep(0);
            setPassword('');
          }
        }}
        title="Permanently delete this vault?"
        description="Changing storage mode deletes your account and all current vault data. Nothing migrates."
      >
        {step === 1 ? (
          <>
            <p className="notice error">
              This deletes the current account and all live vault data. This
              cannot be undone. No files or settings will be transferred to the
              other mode.
            </p>
            <p>
              Cloud resets block access while existing upload signatures expire.
              Stop uploads on every device first. Cloud cleanup also removes
              orphaned UUID objects in the configured bucket’s VaultSpace
              namespaces; this bucket must be dedicated to this vault. Local
              resets remove the encrypted database, files, and key envelope.
              External backups are outside this reset.
            </p>
            <button className="btn" onClick={() => setStep(0)}>
              Keep current mode
            </button>{' '}
            <button className="btn danger" onClick={() => setStep(2)}>
              I understand — continue
            </button>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void change();
            }}
          >
            <label className="form-field">
              Type DELETE MY VAULT
              <Input
                value={phrase}
                onChange={(event) => setPhrase(event.target.value)}
                autoComplete="off"
                required
              />
            </label>
            <label className="form-field">
              {data?.mode === 'local'
                ? 'Current master password'
                : 'Current account password'}
              <PasswordInput
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
            </label>
            <p>All data will be deleted before the new mode becomes active.</p>
            {message && (
              <p role="alert" className="notice error">
                {message}
              </p>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setStep(0);
                setPassword('');
              }}
            >
              Cancel
            </button>{' '}
            <button
              className="btn danger"
              disabled={busy || phrase !== 'DELETE MY VAULT' || !password}
            >
              {busy
                ? 'Verifying and resetting…'
                : 'Delete vault and switch mode'}
            </button>
          </form>
        )}
      </Dialog>
    </section>
  );
}
