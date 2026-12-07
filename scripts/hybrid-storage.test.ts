import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
  mkdir,
  symlink,
  unlink,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolveMode } from '../src/runtime/mode';
import { vaultPaths, writeRuntimeConfig } from '../src/runtime/config';
import {
  unlockVault,
  changeMasterPassword,
} from '../src/features/vault/unlock-service';
import {
  lockLocalVault,
  createLocalSession,
  localCookie,
  sessionFromCookie,
  unlockedVault,
} from '../src/security/local-session';
import { localRepository as repo } from '../src/persistence/local/repository';
import { openSqlCipher } from '../src/persistence/local/connection';
import { localStorage } from '../src/storage/local';
import { localRequest } from '../src/persistence/local/http';
import { CHUNK_SIZE } from '../src/storage/encrypted-format';
import { backendRoute } from '../src/runtime/backend-route';
import {
  withVaultOperation,
  exclusiveVaultOperation,
  releaseRuntimeLease,
} from '../src/runtime/lifecycle';
import { POST as vaultPost } from '../src/app/api/vault/route';
import { readRuntimeConfig } from '../src/runtime/config';
import { eraseLocalVaultData } from '../src/features/vault/switch-service';
import { resetCloudData } from '../src/features/vault/reset-coordinator';
import { undoFileAction } from '../src/features/files/undo-service';
import { rememberUndo, consumeUndo } from '../src/features/files/undo-store';
import { linkedVideoPage } from '../src/lib/linked-video-page';

test('embedded player pages work without cloud configuration and reject self embeds', () => {
  const previous = process.env.BETTER_AUTH_URL;
  delete process.env.BETTER_AUTH_URL;
  const descriptor = {
    version: 1,
    embedUrl: 'https://www.youtube.com/embed/YE7VzlLtp-4',
    sourceUrl: 'https://www.youtube.com/watch?v=YE7VzlLtp-4',
    title: 'Big Buck Bunny',
    provider: 'YouTube',
  };
  try {
    assert.equal(
      linkedVideoPage(JSON.stringify(descriptor), new Headers()).status,
      200,
    );
    assert.throws(
      () =>
        linkedVideoPage(
          JSON.stringify(descriptor),
          new Headers(),
          'https://www.youtube.com',
        ),
      /Invalid external player/,
    );
    assert.throws(
      () =>
        linkedVideoPage(
          JSON.stringify({
            ...descriptor,
            embedUrl: 'http://www.youtube.com/embed/YE7VzlLtp-4',
          }),
          new Headers(),
        ),
      /Invalid external player/,
    );
  } finally {
    if (previous === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = previous;
  }
});

test('mode resolution honors deployment, override, environment, and default', () => {
  assert.equal(resolveMode({}).mode, 'cloud');
  assert.equal(resolveMode({ VAULTSPACE_MODE: 'local' }).mode, 'local');
  assert.equal(
    resolveMode({ VAULTSPACE_MODE: 'local' }, 'cloud').source,
    'settings',
  );
  assert.equal(
    resolveMode({ VERCEL: '1', VAULTSPACE_MODE: 'local' }, 'local').mode,
    'cloud',
  );
  assert.equal(
    resolveMode({ NODE_ENV: 'production', VAULTSPACE_MODE: 'local' }).mode,
    'local',
  );
  assert.throws(() => resolveMode({ VAULTSPACE_MODE: 'typo' }));
});
test('cloud reset verifies objects before erasing the account and retries failures', async () => {
  const objects = new Set(['tracked', 'orphan']);
  let erased = false,
    fail = true;
  const operations = {
    listObjects: async () => [...objects],
    abortMultipart: async () => {},
    removeObject: async (key: string) => {
      if (fail && key === 'orphan') throw new Error('simulated storage outage');
      objects.delete(key);
    },
    objectExists: async (key: string) => objects.has(key),
    eraseAccount: async () => {
      erased = true;
    },
  };
  await assert.rejects(
    resetCloudData(['tracked'], operations),
    /storage outage/,
  );
  assert.equal(erased, false);
  assert.ok(objects.has('orphan'));
  fail = false;
  await resetCloudData(['tracked'], operations);
  assert.equal(erased, true);
  assert.equal(objects.size, 0);
});

test('Undo receipts encrypt metadata and reject tampering, wrong sessions and expiry', () => {
  const key = randomBytes(32),
    id = 'a5df5c80-9dc1-4861-aeaf-1550dfd0cd43';
  const receipt = rememberUndo(
    {
      ownerId: 'owner',
      sessionId: 'session',
      before: [{ id, fields: { displayName: 'secret-old.txt' } }],
      after: [{ id, fields: { displayName: 'secret-new.txt' } }],
      label: 'File renamed',
    },
    key,
  );
  assert.equal(
    Buffer.from(receipt.token, 'base64url').includes(
      Buffer.from('secret-old.txt'),
    ),
    false,
  );
  assert.equal(
    consumeUndo(receipt.token, 'owner', 'session', key).before[0].fields
      .displayName,
    'secret-old.txt',
  );
  assert.throws(() =>
    consumeUndo(receipt.token, 'owner', 'other-session', key),
  );
  const corrupt = Buffer.from(receipt.token, 'base64url');
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() =>
    consumeUndo(corrupt.toString('base64url'), 'owner', 'session', key),
  );
  const now = Date.now;
  Date.now = () => receipt.expiresAt + 1;
  try {
    assert.throws(() => consumeUndo(receipt.token, 'owner', 'session', key));
  } finally {
    Date.now = now;
    key.fill(0);
  }
});
test('encrypted local vault and API lifecycle', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'vaultspace-test-'));
  const originalHome = process.env.VAULTSPACE_HOME,
    originalMode = process.env.VAULTSPACE_MODE;
  process.env.VAULTSPACE_HOME = root;
  process.env.VAULTSPACE_MODE = 'local';
  const password = 'a strong test-only master password';
  try {
    writeRuntimeConfig({ version: 1, active: 'local' });
    await unlockVault(password, {
      name: 'Private Test Owner',
      email: 'private@example.test',
    });
    let cookie = localCookie(
      createLocalSession('local-owner', 'test').token,
    ).split(';')[0];
    const request = (path: string, body?: unknown, method = 'POST') =>
      new Request('http://localhost:3000' + path, {
        method: body === undefined ? 'GET' : method,
        headers: {
          cookie,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    await t.test(
      'genuine SQLCipher rejects wrong keys and hides metadata on disk',
      async () => {
        assert.throws(() => openSqlCipher(randomBytes(32)));
        const bytes = await readFile(vaultPaths().database);
        assert.notEqual(bytes.subarray(0, 16).toString(), 'SQLite format 3\0');
        for (const entry of await readdir(vaultPaths().data))
          if (entry.startsWith('database'))
            assert.equal(
              (await readFile(join(vaultPaths().data, entry))).includes(
                Buffer.from('Private Test Owner'),
              ),
              false,
            );
      },
    );
    await t.test(
      'UUID ciphertext files support authenticated cross-chunk ranges',
      async () => {
        const body = randomBytes(CHUNK_SIZE * 2 + 79),
          marker = Buffer.from('sensitive original content');
        marker.copy(body, CHUNK_SIZE - 12);
        await localStorage.write(
          'originals/private-document.pdf',
          (async function* () {
            yield body;
          })(),
          'application/pdf',
          body.length,
        );
        const files = await readdir(vaultPaths().objects);
        assert.equal(files.length, 1);
        assert.match(files[0], /^[a-f0-9-]{36}$/);
        const encrypted = await readFile(join(vaultPaths().objects, files[0]));
        assert.equal(encrypted.includes(marker), false);
        const result = await localStorage.read(
          'originals/private-document.pdf',
          `bytes=${CHUNK_SIZE - 20}-${CHUNK_SIZE + 30}`,
        );
        assert.deepEqual(
          Buffer.from(await new Response(result.stream).arrayBuffer()),
          body.subarray(CHUNK_SIZE - 20, CHUNK_SIZE + 31),
        );
        encrypted[40] ^= 1;
        await writeFile(join(vaultPaths().objects, files[0]), encrypted);
        const corrupt = await localStorage.read(
          'originals/private-document.pdf',
        );
        await assert.rejects(new Response(corrupt.stream).arrayBuffer());
        await localStorage.remove('originals/private-document.pdf');
      },
    );
    await t.test(
      'authenticated upload, download, folders, annotations, and deletion',
      async () => {
        const body = Buffer.from('private plain text data');
        const create = await localRequest(
          request('/api/uploads', {
            action: 'create',
            name: 'secret.txt',
            mime: 'text/plain',
            size: body.length,
            folderId: null,
            checksum: null,
            duplicatePolicy: 'keep',
          }),
        );
        assert.equal(create.status, 200, await create.clone().text());
        const session = await create.json();
        const put = await localRequest(
          new Request('http://localhost:3000' + session.url, {
            method: 'PUT',
            headers: { cookie, Origin: 'http://localhost:3000' },
            body,
          }),
        );
        assert.equal(put.status, 204, await put.text());
        const complete = await localRequest(
          request('/api/uploads', { action: 'complete', id: session.id }),
        );
        assert.equal(complete.status, 200, await complete.clone().text());
        const files = await (await localRequest(request('/api/files'))).json();
        assert.equal(files.count, 1);
        assert.equal(files.files[0].displayName, 'secret.txt');
        const content = await localRequest(
          request(`/api/files/${session.fileId}/content`),
        );
        assert.equal(await content.text(), body.toString());
        assert.equal(content.headers.get('cache-control'), 'no-store');
        const foreign = await localRequest(
          new Request('http://localhost:3000/api/files', {
            headers: {
              cookie,
              Origin: 'https://evil.test',
              'Sec-Fetch-Site': 'cross-site',
            },
          }),
        );
        assert.equal(foreign.status, 403);
        const noSession = await localRequest(
          new Request('http://localhost:3000/api/files'),
        );
        assert.equal(noSession.status, 401);
        const trash = await localRequest(
          request('/api/files', {
            operation: 'bulk',
            action: 'trash',
            ids: [session.fileId],
          }),
        );
        assert.equal(trash.status, 200);
        const remove = await localRequest(
          request('/api/files', {
            operation: 'bulk',
            action: 'delete',
            ids: [session.fileId],
          }),
        );
        assert.equal(remove.status, 200, await remove.clone().text());
        assert.equal(repo.list('file').length, 0);
        assert.equal((await readdir(vaultPaths().objects)).length, 0);
      },
    );
    await t.test(
      'local saved links use encrypted metadata and authenticated previews',
      async () => {
        const source = 'https://example.com/private-bookmark.png';
        const saved = await localRequest(
          request('/api/files/import', {
            url: source,
            bookmarkOnly: true,
            name: 'Encrypted link',
          }),
        );
        assert.equal(saved.status, 200, await saved.clone().text());
        const result = await saved.json();
        assert.equal(result.kind, 'bookmark');
        const file = repo.get<
          import('../src/persistence/local/models').LocalFile
        >('file', result.fileId)!;
        assert.equal(file.sourceUrl, source);
        assert.equal(file.sizeBytes, 0);
        assert.equal(file.processingStatus, 'ready');
        repo.put('file', {
          ...file,
          sourceUrl: 'https://video.example/playlist.m3u8',
          externalMedia: {
            kind: 'bookmark',
            url: 'https://video.example/playlist.m3u8',
          },
        });
        const upgraded = await localRequest(request(`/api/files/${file.id}`));
        assert.equal(
          (await upgraded.json()).file.mimeType,
          'application/vnd.apple.mpegurl',
        );
        assert.equal(
          (await (await localRequest(request(`/api/files/${file.id}`))).json())
            .file.canCaptureThumbnail,
          true,
        );
        repo.put('file', file);
        const preview = await localRequest(
          request(`/api/files/${file.id}/content`),
        );
        assert.equal(preview.status, 200);
        assert.match(await preview.text(), /Saved link/);
        const shortcut = await localRequest(
          request(`/api/files/${file.id}/download`),
        );
        assert.equal(shortcut.status, 200);
        assert.match(await shortcut.text(), /\[InternetShortcut\]/);

        // A prepared remote-image fixture exercises the same content and gallery paths
        // without relying on a third-party website in the regression suite.
        repo.put('file', {
          ...file,
          mimeType: 'image/png',
          externalMedia: { kind: 'image', url: source, mimeType: 'image/png' },
        });
        const image = await localRequest(
          request(`/api/files/${file.id}/content`),
        );
        assert.equal(image.status, 302);
        assert.equal(image.headers.get('Location'), source);
        assert.equal(
          (
            await localRequest(
              request(`/api/files/${file.id}/content?capture=1`),
            )
          ).status,
          400,
          'capture source only accepts direct videos',
        );
        const gallery = await localRequest(request('/api/files?view=gallery'));
        const imageEntry = (await gallery.json()).files.find(
          (item: { id: string }) => item.id === file.id,
        );
        assert.equal(
          imageEntry.hasThumbnail,
          true,
          'external images expose their remote thumbnail',
        );

        repo.put('file', {
          ...file,
          sourceUrl: 'https://www.youtube.com/watch?v=YE7VzlLtp-4',
          mimeType: 'video/x-vaultspace-embed',
          externalMedia: {
            kind: 'embed',
            url: 'https://www.youtube.com/embed/YE7VzlLtp-4',
            posterUrl: 'https://i.ytimg.com/vi/YE7VzlLtp-4/hqdefault.jpg',
            provider: 'YouTube',
          },
        });
        const embedded = await localRequest(
          request(`/api/files/${file.id}/content`),
        );
        assert.equal(embedded.status, 200, await embedded.clone().text());
        assert.match(
          await embedded.text(),
          /https:\/\/www.youtube.com\/embed\/YE7VzlLtp-4/,
        );
        const detail = (
          await (await localRequest(request(`/api/files/${file.id}`))).json()
        ).file;
        assert.equal(
          detail.hasThumbnail,
          true,
          'provider posters appear in local file details',
        );
        const poster = await localRequest(
          request(`/api/files/${file.id}/content?thumbnail=1`),
        );
        assert.equal(poster.status, 302);
        assert.equal(
          poster.headers.get('Location'),
          'https://i.ytimg.com/vi/YE7VzlLtp-4/hqdefault.jpg',
        );

        const videoUrl =
          'https://developer.mozilla.org/shared-assets/videos/flower.mp4';
        repo.put('file', {
          ...file,
          sourceUrl: videoUrl,
          mimeType: 'video/mp4',
          originalFilename: 'flower.mp4',
          extension: 'mp4',
          externalMedia: {
            kind: 'video',
            url: videoUrl,
            mimeType: 'video/mp4',
          },
        });
        const beforeCapture = (
          await (await localRequest(request(`/api/files/${file.id}`))).json()
        ).file;
        assert.equal(beforeCapture.hasThumbnail, false);
        assert.equal(beforeCapture.canCaptureThumbnail, true);
        assert.equal(
          (
            await localRequest(
              new Request(
                `http://localhost:3000/api/files/${file.id}/content?capture=1`,
              ),
            )
          ).status,
          401,
          'capture source requires a vault session',
        );
        assert.equal(
          (
            await localRequest(
              new Request(
                `http://localhost:3000/api/files/${file.id}/content?capture=1`,
                {
                  headers: { cookie, Range: 'bytes=20-10' },
                },
              ),
            )
          ).status,
          416,
          'capture source rejects invalid ranges before fetching',
        );
        const { default: sharp } = await import('sharp');
        const frame = await sharp({
          create: { width: 4, height: 4, channels: 3, background: '#437c98' },
        })
          .jpeg()
          .toBuffer();
        const captured = await localRequest(
          new Request(
            `http://localhost:3000/api/files/${file.id}/thumbnail?width=4&height=4`,
            {
              method: 'POST',
              headers: {
                cookie,
                origin: 'http://localhost:3000',
                'content-type': 'image/jpeg',
              },
              body: new Uint8Array(frame),
            },
          ),
        );
        assert.equal(captured.status, 200, await captured.clone().text());
        const thumbnail = await localRequest(
          request(`/api/files/${file.id}/content?thumbnail=1`),
        );
        assert.equal(
          thumbnail.status,
          200,
          'captured local thumbnails override the remote poster path',
        );
        assert.equal(thumbnail.headers.get('Content-Type'), 'image/webp');
        const webp = Buffer.from(await thumbnail.arrayBuffer());
        assert.equal(webp.subarray(8, 12).toString(), 'WEBP');
        assert.equal(
          (await (await localRequest(request(`/api/files/${file.id}`))).json())
            .file.hasThumbnail,
          true,
        );
        const original = await localRequest(
          request(`/api/files/${file.id}/content`),
        );
        assert.equal(
          original.headers.get('Location'),
          videoUrl,
          'the original stays remote',
        );
        for (const entry of await readdir(vaultPaths().objects))
          assert.equal(
            (await readFile(join(vaultPaths().objects, entry))).includes(webp),
            false,
            'captured thumbnail is encrypted at rest',
          );
        const missingFolder = await localRequest(
          request('/api/files/import', {
            url: source,
            bookmarkOnly: true,
            folderId: '00000000-0000-4000-8000-000000000001',
          }),
        );
        assert.equal(missingFolder.status, 404);
        const invalid = await localRequest(
          request('/api/files/import', { url: 'file:///D:/secret.png' }),
        );
        assert.equal(invalid.status, 400);
        for (const entry of await readdir(vaultPaths().data))
          if (entry.startsWith('database'))
            assert.equal(
              (await readFile(join(vaultPaths().data, entry))).includes(
                Buffer.from(source),
              ),
              false,
            );
        const trash = await localRequest(
          request('/api/files', {
            operation: 'bulk',
            action: 'trash',
            ids: [file.id],
          }),
        );
        assert.equal(trash.status, 200, await trash.clone().text());
        const remove = await localRequest(
          request('/api/files', {
            operation: 'bulk',
            action: 'delete',
            ids: [file.id],
          }),
        );
        assert.equal(remove.status, 200, await remove.clone().text());
        assert.equal(repo.get('file', file.id), undefined);
      },
    );
    await t.test(
      'lock requires master password again; password changes rewrap keys',
      async () => {
        const next = 'a different strong master password';
        await changeMasterPassword(password, next);
        lockLocalVault();
        assert.throws(() => repo.list('owner'));
        await assert.rejects(unlockVault(password));
        await unlockVault(next);
        assert.equal(repo.list('owner').length, 1);
        cookie = localCookie(
          createLocalSession('local-owner', 'test').token,
        ).split(';')[0];
        assert.equal(
          (await localRequest(request('/api/settings'))).status,
          200,
        );
      },
    );
    await t.test(
      'device sign-out keeps other sessions; lock-all revokes every device',
      async () => {
        const phone = localCookie(
          createLocalSession('local-owner', 'phone').token,
        ).split(';')[0];
        const state = unlockedVault(false);
        const touched = state.touched;
        sessionFromCookie(phone, false);
        assert.equal(
          state.touched,
          touched,
          'session checks do not extend inactivity',
        );
        const response = await localRequest(request('/api/auth/sign-out', {}));
        assert.equal(response.status, 200);
        assert.throws(() => sessionFromCookie(cookie));
        assert.equal(sessionFromCookie(phone).userId, 'local-owner');
        cookie = phone;
        const sessions = await (
          await localRequest(request('/api/auth/list-sessions'))
        ).json();
        assert.ok(
          sessions.every(
            (s: { token: string }) =>
              s.token !== sessionFromCookie(phone).token,
          ),
        );
        const locked = await vaultPost(
          request('/api/vault', { action: 'lock' }),
        );
        assert.equal(locked.status, 200);
        assert.throws(() => sessionFromCookie(phone));
        await unlockVault('a different strong master password');
        cookie = localCookie(
          createLocalSession('local-owner', 'test').token,
        ).split(';')[0];
      },
    );
    await t.test(
      'LAN access requires the HTTPS gateway secret and exact origin',
      async () => {
        const previousOrigin = process.env.VAULTSPACE_MOBILE_ORIGIN;
        const previousToken = process.env.VAULTSPACE_GATEWAY_TOKEN;
        const origin = 'https://192.168.1.59:43128';
        process.env.VAULTSPACE_MOBILE_ORIGIN = origin;
        process.env.VAULTSPACE_GATEWAY_TOKEN = 'a'.repeat(64);
        try {
          const mobile = (
            token: string,
            source = origin,
            path = '/api/settings',
            body?: unknown,
          ) =>
            new Request('http://localhost:3000' + path, {
              method: body ? 'POST' : 'GET',
              headers: {
                host: '192.168.1.59:43128',
                cookie,
                origin: source,
                'x-vaultspace-gateway': token,
                'content-type': 'application/json',
              },
              body: body ? JSON.stringify(body) : undefined,
            });
          assert.equal((await localRequest(mobile('wrong'))).status, 403);
          assert.equal(
            (
              await localRequest(
                mobile(
                  'a'.repeat(64),
                  'https://evil.example',
                  '/api/settings',
                  {},
                ),
              )
            ).status,
            403,
          );
          assert.equal(
            (await localRequest(mobile('a'.repeat(64)))).status,
            200,
          );
          assert.equal(
            (
              await vaultPost(
                mobile('a'.repeat(64), origin, '/api/vault', {
                  action: 'initialize-local',
                }),
              )
            ).status,
            403,
          );
        } finally {
          if (previousOrigin === undefined)
            delete process.env.VAULTSPACE_MOBILE_ORIGIN;
          else process.env.VAULTSPACE_MOBILE_ORIGIN = previousOrigin;
          if (previousToken === undefined)
            delete process.env.VAULTSPACE_GATEWAY_TOKEN;
          else process.env.VAULTSPACE_GATEWAY_TOKEN = previousToken;
        }
      },
    );
    await t.test(
      'multipart transfers assemble authenticated encrypted parts',
      async () => {
        const body = Buffer.alloc(32 * 1024 * 1024 + 13, 0x5a);
        const created = await localRequest(
          request('/api/uploads', {
            action: 'create',
            name: 'large.bin',
            mime: 'application/octet-stream',
            size: body.length,
            folderId: null,
            duplicatePolicy: 'keep',
          }),
        );
        assert.equal(created.status, 200, await created.clone().text());
        const upload = await created.json();
        assert.equal(upload.multipart, true);
        for (
          let part = 1;
          part <= Math.ceil(body.length / upload.partSize);
          part++
        ) {
          const signed = await (
            await localRequest(
              request('/api/uploads', { action: 'part', id: upload.id, part }),
            )
          ).json();
          const response = await localRequest(
            new Request('http://localhost:3000' + signed.url, {
              method: 'PUT',
              headers: { cookie, Origin: 'http://localhost:3000' },
              body: body.subarray(
                (part - 1) * upload.partSize,
                Math.min(part * upload.partSize, body.length),
              ),
            }),
          );
          assert.equal(response.status, 204, await response.text());
        }
        const completed = await localRequest(
          request('/api/uploads', { action: 'complete', id: upload.id }),
        );
        assert.equal(completed.status, 200, await completed.clone().text());
        const repeated = await localRequest(
          request('/api/uploads', { action: 'complete', id: upload.id }),
        );
        assert.equal(repeated.status, 200);
        const downloaded = await localRequest(
          request(`/api/files/${upload.fileId}/download`),
        );
        assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), body);
        assert.equal(
          (await readdir(vaultPaths().objects)).length,
          1,
          'Staging and multipart ciphertext is removed',
        );
      },
    );
    await t.test(
      'Undo restores renames, moves and trash without overwriting later edits',
      async () => {
        const original =
          repo.list<import('../src/persistence/local/models').LocalFile>(
            'file',
          )[0];
        async function mutate(body: unknown) {
          const response = await backendRoute(
            request('/api/files', body),
            async () => new Response('wrong backend', { status: 500 }),
          );
          assert.equal(response.status, 200, await response.clone().text());
          return response.json();
        }
        const renamed = await mutate({
          operation: 'rename',
          id: original.id,
          name: 'renamed.bin',
        });
        assert.ok(renamed.undo?.token);
        await undoFileAction(
          request('/api/files/undo', {}),
          renamed.undo.token,
        );
        assert.equal(
          repo.get<import('../src/persistence/local/models').LocalFile>(
            'file',
            original.id,
          )!.displayName,
          original.displayName,
        );
        await assert.rejects(
          undoFileAction(request('/api/files/undo', {}), renamed.undo.token),
          /changed since/,
        );
        const folder = await (
          await localRequest(
            request('/api/files', {
              operation: 'folder-create',
              name: 'Undo destination',
            }),
          )
        ).json();
        const moved = await mutate({
          operation: 'bulk',
          action: 'move',
          ids: [original.id],
          folderId: folder.id,
        });
        await undoFileAction(request('/api/files/undo', {}), moved.undo.token);
        assert.equal(
          repo.get<import('../src/persistence/local/models').LocalFile>(
            'file',
            original.id,
          )!.folderId,
          null,
        );
        const trashed = await mutate({
          operation: 'bulk',
          action: 'trash',
          ids: [original.id],
        });
        await undoFileAction(
          request('/api/files/undo', {}),
          trashed.undo.token,
        );
        assert.equal(
          repo.get<import('../src/persistence/local/models').LocalFile>(
            'file',
            original.id,
          )!.deletedAt,
          null,
        );
        const stale = await mutate({
          operation: 'rename',
          id: original.id,
          name: 'older.bin',
        });
        await mutate({
          operation: 'rename',
          id: original.id,
          name: 'newer.bin',
        });
        await assert.rejects(
          undoFileAction(request('/api/files/undo', {}), stale.undo.token),
          /changed since/,
        );
        assert.equal(
          repo.get<import('../src/persistence/local/models').LocalFile>(
            'file',
            original.id,
          )!.displayName,
          'newer.bin',
        );
      },
    );
    await t.test(
      '30-item file and folder pages search the whole library without leaking protected descendants',
      async () => {
        const ids: { kind: string; id: string }[] = [];
        const template =
          repo.list<import('../src/persistence/local/models').LocalFile>(
            'file',
          )[0];
        assert.ok(template);
        const put = <T extends { id: string }>(kind: string, value: T) => {
          repo.put(kind, value);
          ids.push({ kind, id: value.id });
        };
        const now = new Date().toISOString();
        const parent = randomUUID(),
          secretParent = randomUUID();
        const folder = (
          id: string,
          name: string,
          parentId: string | null = null,
          passwordHash: string | null = null,
        ) => ({
          id,
          name,
          parentId,
          passwordHash,
          description: '',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          purgeRequestedAt: null,
          deletionRootId: null,
          protected: Boolean(passwordHash),
          locked: Boolean(passwordHash),
        });
        try {
          put('folder', folder(parent, 'Ordinary parent'));
          put(
            'folder',
            folder(secretParent, 'Private parent', null, 'protected'),
          );
          put(
            'folder',
            folder(randomUUID(), 'scroll-check-hidden-folder', secretParent),
          );
          for (let index = 0; index < 81; index++)
            put(
              'folder',
              folder(
                randomUUID(),
                `scroll-check-folder-${String(index).padStart(3, '0')}`,
                index === 80 ? parent : null,
              ),
            );
          for (let index = 0; index < 120; index++)
            put('file', {
              ...template,
              id: randomUUID(),
              folderId: index === 0 ? parent : null,
              displayName: `scroll-check-file-${String(index).padStart(3, '0')}`,
              starredAt: null,
              deletedAt: null,
              processingStatus: 'ready',
              thumbnailKey: null,
              thumbnailBytes: 0,
            });
          put('file', {
            ...template,
            id: randomUUID(),
            folderId: secretParent,
            displayName: 'scroll-check-secret-file',
          });
          const parentCounts = await (
            await localRequest(
              request('/api/files?view=root&q=Ordinary%20parent'),
            )
          ).json();
          assert.equal(
            parentCounts.folders[0].itemCount,
            2,
            'counts include a direct file and a direct subfolder',
          );
          const lockedCounts = await (
            await localRequest(
              request('/api/files?view=root&q=Private%20parent'),
            )
          ).json();
          assert.equal(
            lockedCounts.folders[0].itemCount,
            null,
            'locked folders do not expose counts',
          );
          sessionFromCookie(cookie).unlockedFolders.add(secretParent);
          const unlockedCounts = await (
            await localRequest(
              request('/api/files?view=root&q=Private%20parent'),
            )
          ).json();
          assert.equal(unlockedCounts.folders[0].itemCount, 2);
          const seen = new Set<string>();
          const folders = new Set<string>();
          for (let page = 1; page <= 4; page++) {
            const response = await localRequest(
              request(
                `/api/files?view=all&folderSearch=true&q=scroll-check&limit=30&folderLimit=30&page=${page}&folderPage=${page}&sort=name&direction=asc`,
              ),
            );
            assert.equal(response.status, 200);
            const data = await response.json();
            assert.equal(data.count, 120);
            assert.equal(data.folderCount, 81);
            assert.equal(data.files.length, 30);
            assert.equal(
              data.folders.length,
              page <= 2 ? 30 : page === 3 ? 21 : 0,
            );
            for (const file of data.files) {
              assert.ok(!seen.has(file.id));
              seen.add(file.id);
            }
            for (const item of data.folders) {
              assert.ok(!folders.has(item.id));
              folders.add(item.id);
            }
          }
          assert.equal(seen.size, 120);
          assert.equal(folders.size, 81);
          const suggestions = await (
            await localRequest(
              request('/api/search/suggestions?q=scroll-check'),
            )
          ).json();
          assert.equal(suggestions.files.length, 5);
          assert.equal(suggestions.folders.length, 5);
          assert.ok(
            !suggestions.files.some((file: { displayName: string }) =>
              file.displayName.includes('secret'),
            ),
          );
          assert.ok(
            !suggestions.folders.some((item: { name: string }) =>
              item.name.includes('hidden'),
            ),
          );
          const nested = await (
            await localRequest(
              request(
                `/api/files?view=root&folder=${parent}&q=scroll-check&folderLimit=30`,
              ),
            )
          ).json();
          assert.equal(nested.folders.length, 1);
        } finally {
          sessionFromCookie(cookie).unlockedFolders.delete(secretParent);
          for (const item of ids.reverse()) repo.remove(item.kind, item.id);
        }
      },
    );
    await t.test(
      'folder covers use an existing image, preserve originals, and respect folder access',
      async () => {
        const template =
          repo.list<import('../src/persistence/local/models').LocalFile>(
            'file',
          )[0];
        const create = async (name: string) =>
          (
            await (
              await localRequest(
                request('/api/files', { operation: 'folder-create', name }),
              )
            ).json()
          ).id as string;
        const folderId = await create('Cover check A'),
          otherId = await create('Cover check B');
        const imageId = randomUUID(),
          videoId = randomUUID(),
          outsideId = randomUUID();
        const source = 'https://example.com/folder-cover.png';
        const image = {
          ...template,
          id: imageId,
          displayName: 'Cover image.png',
          originalFilename: 'Cover image.png',
          folderId,
          uploadStatus: 'complete',
          processingStatus: 'ready',
          mimeType: 'image/png',
          extension: 'png',
          deletedAt: null,
          thumbnailKey: null,
          thumbnailBytes: 0,
          r2ObjectKey: `links/${imageId}`,
          sourceUrl: source,
          externalMedia: { kind: 'image' as const, url: source },
        };
        repo.put('file', image);
        repo.put('file', { ...image, id: outsideId, folderId: otherId });
        repo.put('file', {
          ...image,
          id: videoId,
          mimeType: 'video/mp4',
          externalMedia: {
            kind: 'video',
            url: 'https://example.com/video.mp4',
          },
        });
        const objects = (await readdir(vaultPaths().objects)).length;
        const update = (fileId: string | null) =>
          localRequest(
            request('/api/files', {
              operation: 'folder-cover',
              id: folderId,
              fileId,
            }),
          );
        const readFolder = async () =>
          (
            await (
              await localRequest(
                request('/api/files?view=root&q=Cover%20check%20A'),
              )
            ).json()
          ).folders[0];
        const readCurrentFolder = async () =>
          (
            await (
              await localRequest(request(`/api/files?folder=${folderId}`))
            ).json()
          ).currentFolder;
        try {
          assert.equal((await update(outsideId)).status, 400);
          assert.equal((await update(videoId)).status, 400);
          assert.equal((await update(imageId)).status, 200);
          assert.equal((await readFolder()).coverFile.id, imageId);
          assert.equal((await readFolder()).coverFileId, undefined);
          assert.equal((await readCurrentFolder()).canSetCover, true);
          assert.equal((await readCurrentFolder()).coverFile.id, imageId);
          repo.put('file', { ...image, deletedAt: new Date().toISOString() });
          assert.equal(
            (await readFolder()).coverFile,
            null,
            'trashed images cannot represent a folder',
          );
          repo.put('file', { ...image, folderId: otherId });
          assert.equal(
            (await readFolder()).coverFile,
            null,
            'moving an image out removes it from the visible cover',
          );
          repo.put('file', image);
          const folder = repo.get<
            import('../src/persistence/local/models').LocalFolder
          >('folder', folderId)!;
          repo.put('folder', { ...folder, passwordHash: 'protected fixture' });
          const locked = await readFolder();
          assert.equal(locked.coverFile, null);
          assert.equal(locked.coverFileId, undefined);
          assert.equal(locked.hasCustomCover, false);
          assert.equal(await readCurrentFolder(), undefined);
          assert.equal((await update(null)).status, 423);
          sessionFromCookie(cookie).unlockedFolders.add(folderId);
          assert.equal((await readFolder()).coverFile.id, imageId);
          assert.equal((await update(null)).status, 200);
          assert.equal((await readFolder()).coverFile, null);
          assert.equal(
            repo.get('file', imageId)?.id,
            imageId,
            'clearing a cover never deletes its original',
          );
          assert.equal(
            (await readdir(vaultPaths().objects)).length,
            objects,
            'choosing a cover does not copy image bytes',
          );
        } finally {
          sessionFromCookie(cookie).unlockedFolders.delete(folderId);
          for (const id of [imageId, outsideId, videoId])
            repo.remove('file', id);
          repo.remove('folder', folderId);
          repo.remove('folder', otherId);
        }
      },
    );
    await t.test(
      'protected folder access and discovery remain private',
      async () => {
        const folderResponse = await localRequest(
          request('/api/files', {
            operation: 'folder-create',
            name: 'Private folder',
            password: 'folder password 123',
          }),
        );
        assert.equal(folderResponse.status, 200);
        const folder = await folderResponse.json();
        const file = repo.list<{ id: string }>('file')[0];
        const denied = await localRequest(
          request('/api/files', {
            operation: 'bulk',
            ids: [file.id],
            action: 'move',
            folderId: folder.id,
          }),
        );
        assert.equal(denied.status, 423);
        const unlock = await localRequest(
          request(`/api/folders/${folder.id}/access`, {
            action: 'unlock',
            password: 'folder password 123',
          }),
        );
        assert.equal(unlock.status, 200);
        assert.equal(
          (
            await localRequest(
              request('/api/files', {
                operation: 'bulk',
                ids: [file.id],
                action: 'move',
                folderId: folder.id,
              }),
            )
          ).status,
          200,
        );
        assert.equal(
          (await (await localRequest(request('/api/files'))).json()).count,
          0,
          'Unlocking does not expose private files to global discovery',
        );
        assert.equal(
          (
            await (
              await localRequest(
                request('/api/files?view=root&folder=' + folder.id),
              )
            ).json()
          ).count,
          1,
        );
        await localRequest(
          request(`/api/folders/${folder.id}/access`, { action: 'lock' }),
        );
        assert.equal(
          (await localRequest(request(`/api/files/${file.id}/content`))).status,
          423,
        );
        assert.equal(
          (
            await localRequest(
              request(`/api/files/${file.id}/content?capture=1`),
            )
          ).status,
          423,
          'capture source respects locked folder access',
        );
      },
    );
    await t.test(
      'hosted Cloud mode dispatches the original handler despite local config',
      async () => {
        const old = process.env.VERCEL;
        process.env.VERCEL = '1';
        try {
          const response = await backendRoute(
            new Request('https://cloud.example/api/files'),
            async () => new Response('original cloud handler'),
          );
          assert.equal(await response.text(), 'original cloud handler');
        } finally {
          if (old === undefined) delete process.env.VERCEL;
          else process.env.VERCEL = old;
        }
      },
    );
    await t.test('exclusive reset cannot race an active request', async () => {
      await withVaultOperation(async () => {
        await assert.rejects(
          exclusiveVaultOperation(async () => {}),
          /active uploads/,
        );
      });
      await exclusiveVaultOperation(async () => {
        await assert.rejects(
          withVaultOperation(async () => {}),
          /switching mode/,
        );
      });
    });
    await t.test(
      'reset rejects bad confirmations and incorrect passwords without touching data',
      async () => {
        const before = (await readdir(vaultPaths().objects)).sort();
        const invalid = await vaultPost(
          request('/api/vault', {
            action: 'switch',
            target: 'cloud',
            acknowledged: true,
            confirmation: 'wrong',
            password: 'a different strong master password',
          }),
        );
        assert.equal(invalid.status, 400);
        const wrongPassword = await vaultPost(
          request('/api/vault', {
            action: 'switch',
            target: 'cloud',
            acknowledged: true,
            confirmation: 'DELETE MY VAULT',
            password: 'not the correct master password',
          }),
        );
        assert.notEqual(wrongPassword.status, 200);
        assert.equal(readRuntimeConfig().transition, undefined);
        assert.deepEqual((await readdir(vaultPaths().objects)).sort(), before);
        assert.equal(
          (await localRequest(request('/api/settings'))).status,
          200,
        );
      },
    );
    await t.test(
      'PDF annotations and password-protected shares survive collection retirement',
      async () => {
        const body = Buffer.from(
          '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
        );
        const created = await localRequest(
          request('/api/uploads', {
            action: 'create',
            name: 'private-paper.pdf',
            mime: 'application/pdf',
            size: body.length,
            folderId: null,
            duplicatePolicy: 'keep',
          }),
        );
        const upload = await created.json();
        assert.equal(created.status, 200);
        assert.equal(
          (
            await localRequest(
              new Request('http://localhost:3000' + upload.url, {
                method: 'PUT',
                headers: { cookie, Origin: 'http://localhost:3000' },
                body,
              }),
            )
          ).status,
          204,
        );
        const complete = await localRequest(
          request('/api/uploads', { action: 'complete', id: upload.id }),
        );
        assert.equal(complete.status, 200, await complete.clone().text());
        const annotated = await localRequest(
          request(`/api/pdf/${upload.fileId}`, {
            action: 'annotate',
            pageNumber: 1,
            annotationType: 'note',
            selectedText: null,
            anchorData: null,
            geometryData: null,
            color: '#fde047',
            note: 'Encrypted annotation text',
          }),
        );
        assert.equal(annotated.status, 200, await annotated.clone().text());
        assert.equal(
          (
            await (
              await localRequest(request(`/api/pdf/${upload.fileId}`))
            ).json()
          ).annotations[0].note,
          'Encrypted annotation text',
        );
        const legacyCollection = {
          id: randomUUID(),
          name: 'Legacy album',
          description: '',
          count: 1,
        };
        repo.put('collection', legacyCollection);
        const retired = await localRequest(
          request('/api/files', {
            operation: 'collection-create',
            name: 'Retired album',
          }),
        );
        assert.equal(retired.status, 400);
        const workspace = await (
          await localRequest(request('/api/files'))
        ).json();
        assert.deepEqual(workspace.collections, []);
        assert.equal(
          repo.get('collection', legacyCollection.id)?.id,
          legacyCollection.id,
          'Retiring collections does not erase stored records or their files',
        );
        repo.remove('collection', legacyCollection.id);
        const shared = await localRequest(
          request('/api/shares', {
            action: 'create',
            fileId: upload.fileId,
            expiresAt: null,
            password: 'share password 123',
          }),
        );
        assert.equal(shared.status, 200, await shared.clone().text());
        const link = await shared.json();
        const token = new URL(link.url).pathname.split('/').at(-1),
          sharePath = '/api/public/' + token;
        assert.equal(
          (await localRequest(request(sharePath, { password: 'wrong' })))
            .status,
          403,
        );
        const grant = await localRequest(
          request(sharePath, { password: 'share password 123' }),
        );
        assert.equal(grant.status, 200);
        const shareCookie = grant.headers.get('set-cookie')!.split(';')[0];
        const content = await localRequest(
          new Request('http://localhost:3000' + sharePath, {
            headers: { Cookie: shareCookie },
          }),
        );
        assert.deepEqual(Buffer.from(await content.arrayBuffer()), body);
        await localRequest(
          request('/api/shares', {
            action: 'revoke-file',
            fileId: upload.fileId,
          }),
        );
        assert.equal(
          (
            await localRequest(
              new Request('http://localhost:3000' + sharePath, {
                headers: { Cookie: shareCookie },
              }),
            )
          ).status,
          404,
        );
        for (const entry of await readdir(vaultPaths().data))
          if (entry.startsWith('database'))
            assert.equal(
              (await readFile(join(vaultPaths().data, entry))).includes(
                Buffer.from('Encrypted annotation text'),
              ),
              false,
            );
      },
    );
    await t.test(
      'local reset refuses junctions and removes the entire encrypted vault',
      async () => {
        const outside = join(root, 'unrelated'),
          link = join(vaultPaths().data, 'unsafe-link');
        await mkdir(outside);
        await writeFile(join(outside, 'keep'), 'untouched');
        await symlink(
          outside,
          link,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        await assert.rejects(eraseLocalVaultData(), /symbolic link/);
        assert.equal(
          await readFile(join(outside, 'keep'), 'utf8'),
          'untouched',
        );
        await unlink(link);
        await eraseLocalVaultData();
        assert.equal(existsSync(vaultPaths().data), false);
        assert.equal(existsSync(vaultPaths().config), true);
        assert.throws(() => repo.list('owner'));
      },
    );
  } finally {
    lockLocalVault();
    releaseRuntimeLease(root);
    if (originalHome === undefined) delete process.env.VAULTSPACE_HOME;
    else process.env.VAULTSPACE_HOME = originalHome;
    if (originalMode === undefined) delete process.env.VAULTSPACE_MODE;
    else process.env.VAULTSPACE_MODE = originalMode;
    const rel = relative(tmpdir(), root);
    assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel));
    await rm(root, { recursive: true, force: true });
  }
});
