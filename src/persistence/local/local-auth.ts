import { z } from 'zod';
import { localRepository as repo } from './repository';
import {
  unlockedVault,
  revokeLocalSession,
  LOCAL_COOKIE,
  type LocalSession,
} from '@/security/local-session';
import { changeMasterPassword } from '@/features/vault/unlock-service';
import { boundedJSON, json } from './http';
import type { LocalOwner } from './models';
import { LocalError } from './files';
export function localOwner() {
  const owner = repo.get<LocalOwner>('owner', 'local-owner');
  if (!owner) throw new Error('Local owner is missing.');
  return {
    id: owner.id,
    name: owner.name,
    email: owner.email,
    emailVerified: true,
    image: null,
    createdAt: new Date(owner.createdAt),
    updatedAt: new Date(owner.createdAt),
  };
}
export async function localAuthRequest(
  request: Request,
  session: LocalSession,
) {
  const path = new URL(request.url).pathname.split('/api/auth/')[1];
  if (path === 'get-session')
    return json({
      user: localOwner(),
      session: { ...session, unlockedFolders: undefined },
    });
  if (path === 'list-sessions')
    return json(
      [...unlockedVault().sessions.values()].map((s) => ({
        ...s,
        token: s.id,
        unlockedFolders: undefined,
      })),
    );
  if (request.method !== 'POST')
    throw new LocalError(405, 'METHOD_NOT_ALLOWED', 'Use POST.');
  const raw = await boundedJSON(request);
  if (path === 'update-user') {
    const input = z
        .object({ name: z.string().trim().min(1).max(100) })
        .parse(raw),
      owner = repo.get<LocalOwner>('owner', 'local-owner')!;
    repo.put('owner', { ...owner, name: input.name });
    return json({ success: true });
  }
  if (path === 'change-password') {
    const input = z
      .object({
        currentPassword: z.string().max(1024),
        newPassword: z.string().min(12).max(1024),
      })
      .parse(raw);
    await changeMasterPassword(input.currentPassword, input.newPassword);
    for (const [key, value] of unlockedVault().sessions)
      if (value.id !== session.id) unlockedVault().sessions.delete(key);
    return json({ success: true });
  }
  if (path === 'sign-out') {
    revokeLocalSession(session);
    const response = json({ success: true });
    response.headers.set(
      'Set-Cookie',
      `${LOCAL_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    );
    response.headers.set('Clear-Site-Data', '"cache"');
    return response;
  }
  if (
    ['revoke-session', 'revoke-sessions', 'revoke-other-sessions'].includes(
      path,
    )
  ) {
    const input = z.object({ token: z.string().optional() }).parse(raw);
    for (const [key, value] of unlockedVault().sessions)
      if (
        path === 'revoke-sessions' ||
        (path === 'revoke-other-sessions' && value.id !== session.id) ||
        (path === 'revoke-session' && value.id === input.token)
      )
        unlockedVault().sessions.delete(key);
    return json({ success: true });
  }
  throw new LocalError(
    404,
    'NOT_FOUND',
    'Local authentication operation is unavailable.',
  );
}
