import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type Database from '@signalapp/sqlcipher';
export type LocalUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
};
export type LocalSession = {
  id: string;
  token: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  unlockedFolders: Set<string>;
};
type Unlocked = {
  secret: Buffer;
  database: Database;
  sessions: Map<string, LocalSession>;
  touched: number;
  timer: ReturnType<typeof setInterval>;
};
const globalState = globalThis as typeof globalThis & { localVault?: Unlocked };
export const LOCAL_COOKIE = 'vaultspace_local';
const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');
export function installUnlocked(secret: Buffer, database: Database) {
  if (globalState.localVault) throw new Error('Vault is already unlocked.');
  const timer = setInterval(() => {
    const state = globalState.localVault;
    if (state && Date.now() - state.touched > 15 * 60_000) lockLocalVault();
  }, 15_000);
  timer.unref();
  globalState.localVault = {
    secret,
    database,
    sessions: new Map(),
    touched: Date.now(),
    timer,
  };
}
export function lockLocalVault() {
  const state = globalState.localVault;
  if (!state) return;
  clearInterval(state.timer);
  try {
    state.database.close();
  } finally {
    state.secret.fill(0);
    state.sessions.clear();
    delete globalState.localVault;
  }
}
export function unlockedVault(touch = true) {
  const state = globalState.localVault;
  if (!state) throw new Error('VAULT_LOCKED');
  if (Date.now() - state.touched > 15 * 60_000) {
    lockLocalVault();
    throw new Error('VAULT_LOCKED');
  }
  if (touch) state.touched = Date.now();
  return state;
}
export function localUnlocked() {
  try {
    unlockedVault(false);
    return true;
  } catch {
    return false;
  }
}
export function createLocalSession(userId: string, userAgent: string | null) {
  const state = unlockedVault();
  const token = randomBytes(32).toString('hex'),
    now = new Date();
  const session: LocalSession = {
    id: randomBytes(16).toString('hex'),
    token,
    userId,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 8 * 3600_000),
    ipAddress: null,
    userAgent,
    unlockedFolders: new Set(),
  };
  state.sessions.set(digest(token), session);
  return session;
}
export function sessionFromCookie(cookie: string | null, touch = true) {
  const token = cookie
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(LOCAL_COOKIE + '='))
    ?.slice(LOCAL_COOKIE.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('VAULT_LOCKED');
  const state = unlockedVault(false),
    session = state.sessions.get(digest(token));
  if (
    !session ||
    session.expiresAt.getTime() <= Date.now() ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(session.token))
  )
    throw new Error('VAULT_LOCKED');
  if (touch) state.touched = Date.now();
  return session;
}
export function revokeLocalSession(session: LocalSession) {
  unlockedVault(false).sessions.delete(digest(session.token));
}
export function localCookie(token: string, secure = false) {
  return `${LOCAL_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${secure ? '; Secure' : ''}`;
}
