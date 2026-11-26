'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Link2,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { api } from '@/lib/client';
import { mediaProviderInput, type MediaProvider } from '@/lib/media-provider';
import './media-provider-settings.css';
import { AddMediaLink } from '@/components/files/add-media-link';

type ProviderResponse = { providers: MediaProvider[] };
const queryKey = ['media-providers'];
const endpoint = '/api/settings/media-providers';
type Draft = {
  id?: string;
  name: string;
  websiteUrl: string;
  endpointUrl: string;
  patterns: string;
  enabled: boolean;
};
const emptyDraft = (): Draft => ({
  name: '',
  websiteUrl: '',
  endpointUrl: '',
  patterns: '',
  enabled: true,
});

export function MediaProviderSettings() {
  const client = useQueryClient();
  const {
    data,
    error: queryError,
    isPending,
    refetch,
  } = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      api<ProviderResponse>(endpoint, undefined, 'GET', signal),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<MediaProvider | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [message, setMessage] = useState('');
  const [sampleUrl, setSampleUrl] = useState('');
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{
    url: string;
    kind: 'image' | 'video' | 'bookmark';
    message: string;
  } | null>(null);
  const inFlight = useRef(false);

  async function checkLink(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setChecking(true);
    setError('');
    setMessage('');
    setChecked(null);
    const url = sampleUrl.trim();
    try {
      const result = await api<
        ProviderResponse & {
          kind: 'image' | 'video' | 'bookmark';
          message: string;
        }
      >(endpoint + '/detect', { url });
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, { providers: result.providers });
      setChecked({ url, kind: result.kind, message: result.message });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not check this link. Try again.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
      setChecking(false);
    }
  }

  async function mutate(body: unknown, success: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setFormError('');
    setMessage('');
    try {
      const result = await api<ProviderResponse>(endpoint, body);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
      void client.invalidateQueries({ queryKey });
      setDraft(null);
      setRemoving(null);
      setMessage(success);
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : 'Could not save provider changes.';
      setError(message);
      setFormError(message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || inFlight.current) return;
    const parsed = mediaProviderInput.safeParse({
      name: draft.name,
      websiteUrl: draft.websiteUrl,
      endpointUrl: draft.endpointUrl,
      schemes: draft.patterns
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
      enabled: draft.enabled,
    });
    if (!parsed.success) {
      setFormError(
        parsed.error.issues[0]?.message || 'Check the provider details.',
      );
      return;
    }
    void mutate(
      { action: 'save', id: draft.id, provider: parsed.data },
      draft.id
        ? 'Provider updated. Changes apply to new media links immediately.'
        : 'Provider added. It is ready to use with Add media link.',
    );
  }
  return (
    <section
      className="card settings-section media-provider-settings"
      data-settings-section="providers"
    >
      <div className="provider-heading">
        <h2>
          <Link2 size={18} /> Media links
        </h2>
        <AddMediaLink />
      </div>
      <p>
        To add an image or video, choose Add media link and paste its link. The
        website is detected automatically.
      </p>
      <p className="file-subtitle">
        Unsure whether a link works? Check it below. Any needed website setup is
        saved automatically. No technical details are required.
      </p>
      <form onSubmit={checkLink} className="provider-link-check">
        <label className="form-field">
          Image or video link
          <Input
            type="url"
            required
            maxLength={8192}
            disabled={busy}
            placeholder="Paste an image, video, YouTube, or Vimeo link"
            value={sampleUrl}
            onChange={(event) => {
              setSampleUrl(event.target.value);
              setChecked(null);
              setError('');
            }}
          />
        </label>
        <button
          type="submit"
          className="btn"
          disabled={busy || !sampleUrl.trim()}
        >
          {checking ? (
            <LoaderCircle size={16} className="vault-spinner" />
          ) : (
            <Check size={16} />
          )}
          {checking ? 'Checking…' : 'Check link'}
        </button>
      </form>
      {checked && (
        <div className="provider-check-result">
          <p role="status">
            <Check size={16} /> {checked.message}
          </p>
          <AddMediaLink
            key={checked.url}
            initialUrl={checked.url}
            initialBookmarkOnly={checked.kind === 'bookmark'}
            label={
              checked.kind === 'bookmark'
                ? 'Save link anyway'
                : `Add this ${checked.kind}`
            }
          />
        </div>
      )}
      {message && (
        <p className="notice" role="status">
          <Check size={15} /> {message}
        </p>
      )}
      {error && !draft && !removing && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {queryError && (
        <div className="notice error" role="alert">
          {queryError.message}
          <button type="button" className="btn" onClick={() => void refetch()}>
            <RefreshCw size={15} /> Retry
          </button>
        </div>
      )}
      <details className="provider-advanced">
        <summary>Advanced provider settings (optional)</summary>
        <p className="file-subtitle">
          Most links work without any setup. These controls are for custom
          website integrations.
        </p>
        <button
          type="button"
          className="btn"
          disabled={busy || !data}
          onClick={() => {
            setFormError('');
            setError('');
            setDraft(emptyDraft());
          }}
        >
          <Plus size={16} /> Add manually
        </button>
        {isPending ? (
          <p role="status">
            <LoaderCircle size={16} className="vault-spinner" /> Loading
            providers…
          </p>
        ) : (
          data && (
            <>
              <h3 className="provider-list-title">
                Your custom providers ({data.providers.length})
              </h3>
              {!data.providers.length && (
                <div className="provider-empty">
                  No custom providers yet. The built-in directory and automatic
                  link detection are already active.
                </div>
              )}
              <div className="provider-list">
                {data.providers.map((provider) => (
                  <article className="provider-row" key={provider.id}>
                    <div className="provider-summary">
                      <h3>{provider.name}</h3>
                      <p>{provider.websiteUrl}</p>
                      <span className="file-subtitle">
                        {provider.enabled ? 'Enabled' : 'Disabled'} ·{' '}
                        {provider.schemes.length} link{' '}
                        {provider.schemes.length === 1 ? 'pattern' : 'patterns'}
                      </span>
                    </div>
                    <div className="provider-actions">
                      <label className="provider-enabled">
                        <input
                          type="checkbox"
                          checked={provider.enabled}
                          disabled={busy}
                          onChange={(event) =>
                            void mutate(
                              {
                                action: 'toggle',
                                id: provider.id,
                                enabled: event.target.checked,
                              },
                              `${provider.name} ${event.target.checked ? 'enabled' : 'disabled'}.`,
                            )
                          }
                          aria-label={`Enable ${provider.name}`}
                        />{' '}
                        Enabled
                      </label>
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        aria-label={`Edit ${provider.name}`}
                        onClick={() => {
                          setFormError('');
                          setError('');
                          setDraft({
                            ...provider,
                            patterns: provider.schemes.join('\n'),
                          });
                        }}
                      >
                        <Pencil size={15} /> Edit
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={busy}
                        aria-label={`Remove ${provider.name}`}
                        onClick={() => {
                          setFormError('');
                          setError('');
                          setRemoving(provider);
                        }}
                      >
                        <Trash2 size={15} /> Remove
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )
        )}
      </details>
      <Dialog
        open={Boolean(draft)}
        onOpenChange={(open) => {
          if (!open && !inFlight.current) setDraft(null);
        }}
        title={
          draft?.id
            ? 'Edit advanced provider settings'
            : 'Advanced provider setup'
        }
        description="Optional configuration for custom integrations. Normal image and video links do not require these fields."
      >
        {draft && (
          <form onSubmit={save}>
            <label className="form-field">
              Provider name
              <Input
                required
                maxLength={120}
                disabled={busy}
                placeholder="My video service"
                value={draft.name}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            <label className="form-field">
              Website URL
              <Input
                type="url"
                required
                maxLength={2048}
                disabled={busy}
                placeholder="https://video.example"
                value={draft.websiteUrl}
                onChange={(event) =>
                  setDraft({ ...draft, websiteUrl: event.target.value })
                }
              />
            </label>
            <label className="form-field">
              oEmbed API URL
              <Input
                type="url"
                required
                maxLength={2048}
                disabled={busy}
                placeholder="https://video.example/oembed"
                value={draft.endpointUrl}
                onChange={(event) =>
                  setDraft({ ...draft, endpointUrl: event.target.value })
                }
              />
              <span className="file-subtitle">
                Use the service’s oEmbed endpoint, rather than a video or image
                link.
              </span>
            </label>
            <label className="form-field">
              Supported link patterns (optional)
              <Textarea
                disabled={busy}
                rows={3}
                maxLength={22000}
                placeholder="https://video.example/watch/*"
                value={draft.patterns}
                onChange={(event) =>
                  setDraft({ ...draft, patterns: event.target.value })
                }
              />
              <span className="file-subtitle">
                One pattern per line; * matches any text. Leave blank to match
                links on this website.
              </span>
            </label>
            <label className="provider-enabled">
              <input
                type="checkbox"
                disabled={busy}
                checked={draft.enabled}
                onChange={(event) =>
                  setDraft({ ...draft, enabled: event.target.checked })
                }
              />{' '}
              Enable this provider
            </label>
            {formError && (
              <p className="notice error" role="alert">
                {formError}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy && <LoaderCircle size={15} className="vault-spinner" />}
                {busy ? 'Saving…' : 'Save provider'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
      <Dialog
        open={Boolean(removing)}
        onOpenChange={(open) => {
          if (!open && !inFlight.current) setRemoving(null);
        }}
        title="Remove provider?"
        description={`Remove ${removing?.name || 'this provider'} from custom link detection. Already saved media remains in your vault.`}
      >
        {formError && (
          <p className="notice error" role="alert">
            {formError}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setRemoving(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={busy || !removing}
            onClick={() =>
              removing &&
              void mutate(
                { action: 'delete', id: removing.id },
                'Provider removed. Saved media is unchanged.',
              )
            }
          >
            {busy ? 'Removing…' : 'Remove provider'}
          </button>
        </div>
      </Dialog>
    </section>
  );
}
