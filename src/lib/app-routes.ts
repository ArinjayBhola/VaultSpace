const workspaceViews = new Set([
  'files',
  'gallery',
  'collections',
  'recent',
  'starred',
  'search',
  'documents',
  'trash',
  'shared',
  'analytics',
  'activity',
  'settings',
]);

export function isWorkspacePath(path: string[]) {
  return (
    path.length === 0 ||
    (path.length === 1 && workspaceViews.has(path[0])) ||
    (path.length === 2 &&
      ['folders', 'collections', 'files', 'documents'].includes(path[0]))
  );
}
