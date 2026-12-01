'use client';

import { PasswordInput } from '@/components/ui/password-input';
import { Input } from '@/components/ui/input';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight } from 'lucide-react';
import { AuthShell } from '@/components/auth-shell';
import { api } from '@/lib/client';
const schema = z.object({
  email: z.email(),
  password: z.string().min(1, 'Enter your password.'),
});
export function Login({
  configured,
  canInitializeLocal = false,
}: {
  configured: boolean;
  canInitializeLocal?: boolean;
}) {
  const router = useRouter();
  const client = useQueryClient();
  const [error, setError] = useState('');
  const [initializingLocal, setInitializingLocal] = useState(false);
  async function initializeLocal() {
    setInitializingLocal(true);
    setError('');
    try {
      await api('/api/vault', { action: 'initialize-local' });
      client.clear();
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Reload mode and discard previous authentication state.
      window.location.assign('/login');
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Unable to set up Local mode.',
      );
    } finally {
      setInitializingLocal(false);
    }
  }
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  async function submit(values: z.infer<typeof schema>) {
    setError('');
    try {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(
          data.message ?? 'Unable to sign in. Check your credentials.',
        );
      }
      client.clear();
      router.push('/');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to sign in.');
    }
  }
  return (
    <AuthShell
      title="Welcome back"
      description="Sign in to your personal vault."
    >
      {!configured && (
        <div className="notice">
          <strong>Your vault needs configuration.</strong>
          <br />
          Configure Neon and authentication in <code>.env.local</code>, apply
          migrations, then run <code>npm run owner:provision</code>. Public
          registration is disabled.
        </div>
      )}
      <form onSubmit={handleSubmit(submit)}>
        <label className="form-field">
          Email address
          <Input
            autoComplete="username"
            type="email"
            placeholder="you@example.com"
            {...register('email')}
          />
          {errors.email && (
            <span className="danger">{errors.email.message}</span>
          )}
        </label>
        <label className="form-field">
          Password
          <PasswordInput
            autoComplete="current-password"

            placeholder="Enter your password"
            {...register('password')}
          />
          {errors.password && (
            <span className="danger">{errors.password.message}</span>
          )}
        </label>
        {error && (
          <div role="alert" className="notice error">
            {error}
          </div>
        )}
        <Button disabled={!configured || isSubmitting} className="login-submit">
          {isSubmitting ? 'Signing in…' : 'Sign in to your vault'}
          <ArrowRight size={16} />
        </Button>
      </form>
      {canInitializeLocal && (
        <Button
          type="button"
          variant="outline"
          disabled={initializingLocal || isSubmitting}
          className="login-submit"
          onClick={() => void initializeLocal()}
        >
          {initializingLocal ? 'Setting up...' : 'Set up encrypted Local mode'}
        </Button>
      )}
    </AuthShell>
  );
}
