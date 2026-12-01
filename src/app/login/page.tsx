import { Login } from '@/components/login';
import { modeStatus } from '@/runtime/mode';
import { LocalUnlock } from '@/components/local-unlock';
import { existsSync } from 'node:fs';
import { vaultPaths } from '@/runtime/config';
export const dynamic = 'force-dynamic';
export default function LoginPage() {
  const status = modeStatus();
  if (status.mode === 'local' || status.mismatch || status.transition)
    return <LocalUnlock />;
  return (
    <Login
      canInitializeLocal={
        !status.forced &&
        !status.active &&
        !process.env.DATABASE_URL &&
        !existsSync(vaultPaths().data)
      }
      configured={Boolean(
        process.env.DATABASE_URL &&
        process.env.BETTER_AUTH_SECRET &&
        process.env.BETTER_AUTH_URL,
      )}
    />
  );
}
