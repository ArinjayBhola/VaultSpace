import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapFileQuery, mergeFilePages } from '../src/lib/file-pages';
import { fileQuery } from '../src/lib/file-query';
import { isWorkspacePath, retiredWorkspaceTarget } from '../src/lib/app-routes';
import { fileMutation } from '../src/persistence/contracts/file-mutation';
import type { FileResponse, VaultFile } from '../src/types';

test('retired sections redirect to My files and legacy PDF links retain the reader', () => {
  for (const route of ['collections', 'documents', 'recent']) {
    assert.equal(isWorkspacePath([route]), false);
    assert.equal(retiredWorkspaceTarget('/' + route), '/files');
  }
  assert.equal(
    retiredWorkspaceTarget('/documents/test-file'),
    '/files/test-file',
  );
  assert.equal(retiredWorkspaceTarget('/collections/old-album'), '/files');
  assert.equal(isWorkspacePath(['files', 'test-file']), true);
  assert.equal(
    fileMutation.safeParse({
      operation: 'collection-create',
      name: 'Old album',
    }).success,
    false,
  );
  const query = new URLSearchParams(
    fileQuery(
      '/files',
      new URLSearchParams('collection=old-album&collectionPage=3'),
    ),
  );
  assert.equal(query.has('collection'), false);
  assert.equal(query.has('collectionPage'), false);
});

test('file routes normalize to 30-item batches and search includes folder results', () => {
  const query = new URLSearchParams(
    fileQuery(
      '/search',
      new URLSearchParams('q=report&page=7&type=png&type=png'),
    ),
  );
  assert.equal(query.get('limit'), '30');
  assert.equal(query.get('folderLimit'), '30');
  assert.equal(query.get('page'), '1');
  assert.equal(query.get('folderSearch'), 'true');
  assert.deepEqual(query.getAll('type'), ['png']);
  assert.equal(
    new URLSearchParams(fileQuery('/', new URLSearchParams())).get('limit'),
    '8',
  );
});

test('accumulated pages deduplicate files and folders, and edits update all page shapes', () => {
  const file = (id: string) =>
    ({ id, displayName: id, starredAt: null }) as VaultFile;
  const first: FileResponse = {
    files: [file('a'), file('b')],
    folders: [],
    collections: [],
    breadcrumbs: [],
    count: 3,
    folderCount: 0,
    collectionCount: 0,
    currentCollection: null,
    cleanup: null,
    fileTypes: [],
    page: 1,
    limit: 30,
    updatedAt: '2026-12-05T00:00:00.000Z',
  };
  const second = { ...first, page: 2, files: [file('b'), file('c')] };
  assert.deepEqual(
    mergeFilePages([first, second])?.files.map((item) => item.id),
    ['a', 'b', 'c'],
  );
  const edit = (item: VaultFile) =>
    item.id === 'b'
      ? {
          ...item,
          displayName: 'Renamed',
          starredAt: '2026-12-05T00:00:00.000Z',
        }
      : item;
  const infinite = mapFileQuery(
    { pages: [first, second], pageParams: [1, 2] },
    edit,
  );
  assert.ok(infinite && 'pages' in infinite);
  assert.equal(infinite.pages[0].files[1].displayName, 'Renamed');
  assert.equal(infinite.pages[1].files[0].displayName, 'Renamed');
  assert.deepEqual(infinite.pageParams, [1, 2]);
  const plain = mapFileQuery(first, edit);
  assert.ok(plain && 'files' in plain);
  assert.equal(plain.files[1].displayName, 'Renamed');
  assert.equal(
    first.files[1].displayName,
    'b',
    'cached snapshots remain available for rollback',
  );
});
