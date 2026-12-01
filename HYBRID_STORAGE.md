# Local and Cloud storage

Cloud mode continues to use the existing Neon PostgreSQL schema, migrations,
Better Auth configuration, private R2 bucket, signed uploads, and signed downloads.
The existing cloud handlers sit behind `src/runtime/backend-route.ts`; Local mode
dispatches to the SQLCipher repository instead of translating PostgreSQL SQL.

Mode resolution is: detected hosting deployment, local Settings override,
`VAULTSPACE_MODE`, then Cloud. `NODE_ENV=production` alone does not force Cloud.
Vercel, Netlify, Lambda, Cloud Run, Railway, Render, Fly, and Azure hosting markers
are recognized. For other hosted environments set `VAULTSPACE_DEPLOYMENT=cloud`.
Do not rely on automatic detection for arbitrary self-hosted servers.

## Running locally

Use Node 24.7 or newer in the Node 24 line. Install dependencies with `npm ci`.
The optional `@signalapp/sqlcipher` dependency must be installed for Local mode;
its Windows x64 native build was exercised during implementation. Unsupported
native environments fail closed. There is no unencrypted SQLite fallback.
This binding is licensed AGPL-3.0-only; its license is included in its package.

For a fresh installation set `VAULTSPACE_MODE=local` in `.env.local`, then run
`npm run dev -- --hostname 127.0.0.1` and open `/login`. No Neon, R2, or Better Auth
secrets are required. A fresh installation with no configured database can also
choose Local from the setup screen. Existing configured Neon resources are
treated as an existing Cloud vault and require the confirmed reset flow.

Local API requests accept loopback hosts only. Run one local server process per
vault; a process lease rejects a second server and recovers stale leases after
10 seconds. This is not a multi-worker/serverless local deployment. Keep the process
bound to loopback. Native SQLCipher is loaded only when a vault is unlocked.

Default Windows layout:

```text
%LOCALAPPDATA%/VaultSpace/
  config.json
  data/
    vault.json
    database
    database-wal
    database-shm
    objects/<random UUID, no extension>
    staging/
```

On other systems the default is `~/.local/share/vaultspace`. `VAULTSPACE_HOME`
overrides the root. Keep it outside the repository, public assets, synced folders,
and the web root. `config.json` contains mode/reset state, not encryption keys.
`vault.json` contains public KDF parameters and an authenticated wrapped key.

## Encryption and sessions

Argon2id uses a random 16-byte salt, 64 MiB memory, three passes, and four lanes.
It unwraps a random vault secret using AES-256-GCM. HKDF domain separation produces
database and object keys. SQLCipher receives a raw key, checks `cipher_version`,
encrypts its database/WAL pages, enables memory sanitization, and uses memory-only
temporary storage. Local migrations are independent of PostgreSQL migrations.

Metadata, original filenames, MIME types, and logical-to-physical object mappings
are inside SQLCipher. File content, upload parts, and thumbnails use authenticated
1 MiB AES-256-GCM chunks with unique per-object keys/nonces and authenticated
headers, object identity, length, and chunk index. Reads authenticate each chunk
before returning plaintext; truncated or altered objects fail closed. No plaintext
temporary files are created. Large uploads use the existing browser part protocol
with authenticated local PUT endpoints instead of S3 URLs.

Local sign-in is master-password unlock with in-memory, random HttpOnly session
tokens. Cloud continues using Better Auth. Keys are not saved in cookies, config,
environment variables, or browser storage. Lock, restart, and 15 minutes without
server activity require unlocking again. Signing out locks the local vault.
Changing the local password rewraps its key and revokes other sessions.

Local mode supports image, video, and webpage links using the shared URL resolver.
Link metadata is encrypted in SQLCipher; previews load from the original website
and require internet. Custom media-provider configuration is currently Cloud-only.
Local share links work only on the same computer while the vault is unlocked;
they are not internet-hosted links. Local metadata filtering occurs in the
repository's in-memory query layer; very large libraries will need indexed SQL
query implementations for better performance.

Encryption hides content, not file counts, approximate lengths, timestamps, or
format identifiers. Plaintext exists in process/browser memory while in use.
Operating-system swap, crash dumps, browser downloads, and independent backups
are outside application encryption. There is no lost-password recovery.

## Switching modes

Settings → Storage → Storage mode shows a warning, then requires typing exactly
`DELETE MY VAULT` and verifying the current password. A persisted transition
blocks normal APIs, and a cookie-only reset receipt allows interrupted cleanup
to resume after source credentials/data are deleted. Final confirmation happens
on `/login`; no data is copied between backends.

Use a dedicated R2 bucket. Cloud reset reserves the UUID object namespaces under
`staging/`, `originals/`, and `derived/`, including orphaned objects without current
database records. Stop uploads on every device before beginning a reset.
Cloud resets wait at least 11 minutes for existing upload signatures to expire,
abort tracked and orphaned multipart sessions, delete originals/staging/thumbnails,
verify removal, then delete account records in a PostgreSQL transaction.
Bucket lifecycle rules remain necessary: an already-started remote PUT may
outlive signature expiration. Complete
provider-wide erasure additionally requires controlling in-flight clients and
provider backups; deleting an account does not erase Neon recovery history.

Local resets close SQLCipher, clear in-memory keys/sessions, reject symlinks or
junctions in the managed tree, and remove the complete data directory. The small
mode config remains outside it. Application deletion cannot guarantee physical
SSD erasure or removal of independent copies/backups.

The destination becomes active only after successful cleanup. A Cloud destination
must have configured, reachable services and an empty accounts table; provision
the new owner with the existing `npm run owner:provision` workflow. A Local
destination requires fresh master-password setup. Environment changes never
silently migrate or delete existing data; mismatches require the reset flow.

## Validation

`npm run test:hybrid` uses isolated temporary directories and no live cloud
resources. `npm run build` followed by `npm run test:hybrid-http` exercises the
production server with a separate temporary local vault. Run `npm run typecheck`
and `npm run lint` for static checks. Live Neon/R2 wipe operations must be tested
against dedicated disposable resources, never an existing account.
