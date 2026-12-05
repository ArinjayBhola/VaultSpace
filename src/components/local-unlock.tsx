'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { Button } from '@/components/ui/button';
import { ArrowRight } from 'lucide-react';
import { api } from '@/lib/client';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import type { ModeStatus } from '@/components/settings/storage-mode';
export function LocalUnlock() {
  const router = useRouter();
  const client = useQueryClient();
  const { data, error, refetch } = useQuery({
    queryKey: ['vault-mode'],
    queryFn: () => api<ModeStatus>('/api/vault'),
  });
  const [password, setPassword] = useState(''),
    [confirmation, setConfirmation] = useState(''),
    [name, setName] = useState('Owner'),
    [email, setEmail] = useState('owner@localhost.test'),
    [phrase, setPhrase] = useState(''),
    [acknowledged, setAcknowledged] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function submit(action: string) {
    setBusy(true);
    setMessage('');
    try {
      const result = await api<{
        pending?: boolean;
        message?: string;
        redirect?: string;
      }>('/api/vault', {
        action,
        password,
        confirmation: action === 'switch' ? phrase : confirmation,
        name,
        email,
        acknowledged,
        target: data?.transition?.to ?? data?.mode,
      });
      setPassword('');
      setConfirmation('');
      if (action === 'initialize-local') {
        await refetch();
        return;
      }
      if (action === 'switch' && result.pending) {
        setMessage(result.message ?? 'Cleanup is pending.');
        await refetch();
        return;
      }
      if (action === 'unlock' && (data?.transition || data?.mismatch)) {
        setMessage(
          'Source vault unlocked. Confirm the reset below to finish switching.',
        );
        await refetch();
        return;
      }
      client.clear();
      router.replace(result.redirect ?? '/');
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Unable to open vault.',
      );
    } finally {
      setBusy(false);
    }
  }
  const pending = Boolean(data?.transition || data?.mismatch),
    setup = data?.mode === 'local' && !data.initialized;
  const source = data?.transition?.from ?? data?.active ?? data?.mode;
  return (
    <AuthShell
      title={
        pending
          ? 'Finish vault reset'
          : setup
            ? 'Create your vault'
            : 'Welcome back'
      }
      description={
        pending
          ? 'Confirm the reset to finish changing storage mode.'
          : setup
            ? 'Choose a master password to protect your local vault.'
            : 'Enter your master password to open your personal vault.'
      }
    >
      {(error || message) && (
        <p className="notice error" role="alert">
          {message || error?.message}
        </p>
      )}
      {!data ? (
        <p>Loading vault status…</p>
      ) : data.forced ? (
        <>
          <p>This deployment requires Cloud mode.</p>
          <Link className="btn" href="/login">
            Cloud sign in
          </Link>
        </>
      ) : (
        <>
          {pending ? (
            <>
              <p className="notice error">
                A mode change is pending. Normal vault access is blocked.
                Completing it permanently deletes the source account and data.
                Nothing migrates.
              </p>
              {data.transition?.from === 'cloud' && (
                <p>
                  Cloud upload signatures must expire before cleanup. Finish
                  after{' '}
                  {new Date(data.transition.notBefore).toLocaleTimeString()}.
                </p>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit('switch');
                }}
              >
                <label className="form-field">
                  <span>
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(event) =>
                        setAcknowledged(event.target.checked)
                      }
                    />{' '}
                    I understand all source data and the account will be
                    deleted.
                  </span>
                </label>
                <label className="form-field">
                  Type DELETE MY VAULT
                  <Input
                    value={phrase}
                    onChange={(event) => setPhrase(event.target.value)}
                    required
                    autoComplete="off"
                  />
                </label>
                <label className="form-field">
                  {source === 'local'
                    ? 'Source master password'
                    : 'Source account password'}
                  <PasswordInput
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    autoComplete="current-password"
                  />
                </label>
                {source === 'local' && !data.unlocked && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !password}
                    onClick={() => void submit('unlock')}
                  >
                    Unlock source for cleanup
                  </button>
                )}
                <button
                  className="btn danger"
                  disabled={
                    busy ||
                    !acknowledged ||
                    phrase !== 'DELETE MY VAULT' ||
                    !password
                  }
                >
                  Delete source vault and finish switching
                </button>
              </form>
            </>
          ) : data.mode === 'local' ? (
            <>
              {setup && (
                <p className="login-note muted">
                  Keep your master password safe. It cannot be recovered.
                </p>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit(setup ? 'setup' : 'unlock');
                }}
              >
                {setup && (
                  <>
                    <label className="form-field">
                      Display name
                      <Input
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        required
                        maxLength={100}
                      />
                    </label>
                    <label className="form-field">
                      Account email
                      <Input
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        required
                      />
                    </label>
                  </>
                )}
                <label className="form-field">
                  Master password
                  <PasswordInput
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete={setup ? 'new-password' : 'current-password'}
                    required
                    minLength={12}
                    maxLength={1024}
                  />
                </label>
                {setup && (
                  <label className="form-field">
                    Confirm master password
                    <PasswordInput
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                      autoComplete="new-password"
                      required
                      minLength={12}
                      maxLength={1024}
                    />
                  </label>
                )}
                <Button
                  className="login-submit"
                  disabled={busy || (setup && password !== confirmation)}
                >
                  {busy
                    ? 'Opening…'
                    : setup
                      ? 'Create encrypted vault'
                      : 'Open your vault'}
                  <ArrowRight size={16} />
                </Button>
              </form>
              <p className="muted login-note">
                Your vault locks after 15 minutes of inactivity or when the app
                restarts.
              </p>
            </>
          ) : (
            <>
              <p>Cloud mode is active.</p>
              <Link className="btn" href="/login">
                Cloud sign in
              </Link>
              {data.canInitializeLocal && (
                <>
                  <p>
                    No existing vault is configured. You can create an encrypted
                    local vault instead.
                  </p>
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => void submit('initialize-local')}
                  >
                    Use Local mode
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
    </AuthShell>
  );
}
