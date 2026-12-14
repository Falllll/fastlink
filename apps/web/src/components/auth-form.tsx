'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { credentialsSchema, type User } from '@fastlink/shared';
import { api, ApiError } from '@/lib/api';
import { Button, ErrorNote, Field, Input, Wordmark } from './ui';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const isLogin = mode === 'login';

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const parsed = credentialsSchema.safeParse({ email: form.get('email'), password: form.get('password') });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${String(issue.path[0] ?? 'input')} ${issue.message}` : 'Invalid input');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api<User>(isLogin ? '/api/auth/login' : '/api/auth/register', { method: 'POST', body: parsed.data });
      router.replace('/links');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
      setPending(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-8 px-6">
      <div className="flex flex-col gap-3">
        <Wordmark />
        <h1 className="text-2xl font-semibold tracking-tight">{isLogin ? 'Sign in' : 'Create an account'}</h1>
        <p className="text-sm text-dim">
          {isLogin ? 'Manage your short links and see where they lead.' : 'Short links that stay fast under load.'}
        </p>
      </div>
      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <Field label="Email">
          <Input name="email" type="email" autoComplete="email" required autoFocus />
        </Field>
        <Field label="Password" hint={isLogin ? undefined : 'at least 8 characters'}>
          <Input
            name="password"
            type="password"
            autoComplete={isLogin ? 'current-password' : 'new-password'}
            minLength={8}
            required
          />
        </Field>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        <Button type="submit" disabled={pending} className="mt-1">
          {pending ? 'Working…' : isLogin ? 'Sign in' : 'Create account'}
        </Button>
      </form>
      <p className="text-sm text-faint">
        {isLogin ? 'No account yet? ' : 'Already have an account? '}
        <Link href={isLogin ? '/register' : '/login'} className="text-dim underline-offset-4 hover:text-text hover:underline">
          {isLogin ? 'Create one' : 'Sign in'}
        </Link>
      </p>
    </main>
  );
}
