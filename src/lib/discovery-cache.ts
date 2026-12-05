import type { QueryClient } from '@tanstack/react-query';

const discoveryKeys = new Set([
  'files',
  'analytics',
  'activity',
  'suggestions',
  'shares',
  'folder-picker',
  'folder-details',
  'folder-cover-picker',
]);

export async function refreshDiscoveryAfterMove(client: QueryClient) {
  const filters = {
    predicate: (query: { queryKey: readonly unknown[] }) =>
      discoveryKeys.has(String(query.queryKey[0])),
  };
  await client.cancelQueries(filters);
  const revision = Date.now();
  for (const query of client.getQueryCache().findAll(filters)) {
    // Drop visible data immediately, but retain a newer timestamp so a cached
    // server-rendered page cannot hydrate old, pre-move file names on Back.
    query.setState({
      data: undefined,
      dataUpdatedAt: revision,
      error: null,
      errorUpdatedAt: 0,
      status: 'pending',
      fetchStatus: 'idle',
      isInvalidated: true,
    });
  }
  await client.invalidateQueries({ ...filters, refetchType: 'active' });
}
