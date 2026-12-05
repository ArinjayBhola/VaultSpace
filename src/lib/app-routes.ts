const workspaceViews = new Set([
  'files',
  'gallery',
  'starred',
  'search',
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
    (path.length === 2 && ['folders', 'files'].includes(path[0]))
  );
}

export function retiredWorkspaceTarget(pathname: string) {
  if (
    ['/collections', '/documents', '/recent'].includes(pathname) ||
    pathname.startsWith('/collections/')
  )
    return '/files';
  const document = /^\/documents\/([^/]+)$/.exec(pathname);
  return document ? `/files/${document[1]}` : null;
}
