'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createApiKeySchema, MAX_ACTIVE_API_KEYS, type ApiKey, type CreatedApiKey, type User } from '@fastlink/shared';
import { api, ApiError } from '@/lib/api';
import { AppHeader } from './app-header';
import { Button, ErrorNote, Input } from './ui';

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' };

export function KeysDashboard() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [fresh, setFresh] = useState<CreatedApiKey | null>(null);
  const [attempt, setAttempt] = useState(0);

  const message = useCallback(
    (err: unknown): string => {
      if (err instanceof ApiError && err.status === 401) {
        router.replace('/login');
        return 'Session expired';
      }
      return err instanceof ApiError ? err.message : 'Something went wrong';
    },
    [router],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([api<User>('/api/me'), api<ApiKey[]>('/api/keys')])
      .then(([me, list]) => {
        if (cancelled) return;
        setUser(me);
        setKeys(list);
        setLoad({ status: 'ready' });
      })
      .catch((err: unknown) => !cancelled && setLoad({ status: 'error', message: message(err) }));
    return () => {
      cancelled = true;
    };
  }, [message, attempt]);

  const active = keys.filter((k) => !k.revokedAt).length;

  return (
    <div className="min-h-dvh">
      <AppHeader email={user?.email} />
      <main className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-10">
        <section aria-labelledby="keys-heading" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h1 id="keys-heading" className="text-2xl font-semibold tracking-tight">
              API keys
            </h1>
            <p className="text-sm text-dim">
              Call the REST API with <code className="font-mono text-text">Authorization: Bearer fl_…</code>. A key can
              manage links and read stats; it cannot create or revoke keys.
            </p>
          </div>
          {fresh ? (
            <NewKeyNotice created={fresh} onDone={() => setFresh(null)} />
          ) : (
            <CreateKey
              disabled={load.status !== 'ready' || active >= MAX_ACTIVE_API_KEYS}
              limitReached={active >= MAX_ACTIVE_API_KEYS}
              onCreated={(k) => {
                setKeys((prev) => [k, ...prev]);
                setFresh(k);
              }}
              onError={message}
            />
          )}
        </section>

        <section aria-labelledby="list-heading" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 id="list-heading" className="text-xs font-medium tracking-wider text-faint uppercase">
              Your keys
            </h2>
            {load.status === 'ready' && keys.length > 0 ? (
              <span className="text-xs text-faint tabular-nums">
                {active} of {MAX_ACTIVE_API_KEYS} active
              </span>
            ) : null}
          </div>
          {load.status === 'loading' ? <SkeletonRows /> : null}
          {load.status === 'error' ? (
            <div className="flex items-center justify-between gap-4">
              <ErrorNote>{load.message}</ErrorNote>
              <Button variant="quiet" onClick={() => setAttempt((n) => n + 1)}>
                Retry
              </Button>
            </div>
          ) : null}
          {load.status === 'ready' && keys.length === 0 ? (
            <div className="rounded-lg border border-dashed border-wire px-6 py-12 text-center">
              <p className="text-sm text-dim">No API keys yet.</p>
              <p className="mt-1 text-sm text-faint">Create one above to script link creation or pull stats.</p>
            </div>
          ) : null}
          {keys.length > 0 ? (
            <ul className="divide-y divide-wire overflow-hidden rounded-lg border border-wire">
              {keys.map((k) => (
                <KeyRow
                  key={k.id}
                  apiKey={k}
                  onRevoked={(revoked) => setKeys((prev) => prev.map((p) => (p.id === revoked.id ? revoked : p)))}
                  onError={message}
                />
              ))}
            </ul>
          ) : null}
        </section>
      </main>
    </div>
  );
}

function CreateKey({
  disabled,
  limitReached,
  onCreated,
  onError,
}: {
  disabled: boolean;
  limitReached: boolean;
  onCreated: (k: CreatedApiKey) => void;
  onError: (e: unknown) => string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const parsed = createApiKeySchema.safeParse({ name: String(new FormData(formEl).get('name') ?? '') });
    if (!parsed.success) {
      setError(`Name ${parsed.error.issues[0]?.message ?? 'is invalid'}`);
      return;
    }
    setPending(true);
    setError(null);
    try {
      onCreated(await api<CreatedApiKey>('/api/keys', { method: 'POST', body: parsed.data }));
      formEl.reset();
    } catch (err) {
      setError(onError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3 rounded-lg border border-wire bg-panel p-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="key-name">
          Key name
        </label>
        <Input id="key-name" name="name" placeholder="Name, e.g. deploy script" maxLength={50} autoComplete="off" className="h-11" />
        <Button type="submit" disabled={disabled || pending} className="h-11 shrink-0 px-5">
          {pending ? 'Creating…' : 'Create key'}
        </Button>
      </div>
      {limitReached ? (
        <p className="text-xs text-faint">You have {MAX_ACTIVE_API_KEYS} active keys. Revoke one to create another.</p>
      ) : null}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </form>
  );
}

function NewKeyNotice({ created, onDone }: { created: CreatedApiKey; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
    } catch {
      field.current?.select(); // clipboard blocked: select it so Ctrl+C works
    }
  }

  return (
    <div role="status" className="flex flex-col gap-3 rounded-lg border border-signal/40 bg-signal/[0.06] p-4">
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-semibold text-text">Key “{created.name}” created</p>
        <p className="text-sm text-dim">
          Copy it now. <span className="text-text">You won’t see this key again</span>: FastLink stores only a hash of
          it.
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          ref={field}
          readOnly
          value={created.key}
          aria-label="New API key"
          onFocus={(e) => e.currentTarget.select()}
          className="h-11 w-full rounded-md border border-wire bg-well px-3 font-mono text-sm text-signal"
        />
        <Button onClick={copy} className="h-11 w-28 shrink-0">
          {copied ? 'Copied' : 'Copy key'}
        </Button>
      </div>
      <Button variant="quiet" onClick={onDone} className="self-start">
        {copied ? 'Done' : 'I’ve saved it'}
      </Button>
    </div>
  );
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function KeyRow({
  apiKey,
  onRevoked,
  onError,
}: {
  apiKey: ApiKey;
  onRevoked: (k: ApiKey) => void;
  onError: (e: unknown) => string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoked = apiKey.revokedAt !== null;

  async function revoke() {
    setPending(true);
    setError(null);
    try {
      await api(`/api/keys/${apiKey.id}`, { method: 'DELETE' });
      onRevoked({ ...apiKey, revokedAt: new Date().toISOString() });
    } catch (err) {
      setError(onError(err));
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }

  return (
    <li className="flex flex-col gap-2 bg-panel px-4 py-3">
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className={`truncate text-sm font-medium ${revoked ? 'text-faint' : 'text-text'}`}>{apiKey.name}</span>
            {revoked ? (
              <span className="shrink-0 rounded border border-fault/30 px-1.5 text-[11px] text-fault">revoked</span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-faint">
            <span className={`font-mono ${revoked ? 'line-through' : 'text-dim'}`}>{apiKey.prefix}…</span>
            <span>created {dateFmt.format(new Date(apiKey.createdAt))}</span>
            <span>{apiKey.lastUsedAt ? `last used ${dateTimeFmt.format(new Date(apiKey.lastUsedAt))}` : 'never used'}</span>
            {apiKey.revokedAt ? <span>revoked {dateTimeFmt.format(new Date(apiKey.revokedAt))}</span> : null}
          </div>
        </div>
        {revoked ? null : confirming ? (
          <div className="flex shrink-0 items-center gap-1">
            <span className="hidden text-xs text-dim sm:inline">Revoke? Apps using it stop working.</span>
            <Button variant="quiet" onClick={() => setConfirming(false)} disabled={pending}>
              Cancel
            </Button>
            <button
              type="button"
              onClick={revoke}
              disabled={pending}
              className="inline-flex h-9 items-center rounded-md bg-fault/15 px-3.5 text-sm font-semibold text-fault transition-[background-color,transform] duration-150 hover:bg-fault/25 active:scale-[0.97] disabled:opacity-50"
            >
              {pending ? 'Revoking…' : 'Revoke'}
            </button>
          </div>
        ) : (
          <Button variant="quiet" onClick={() => setConfirming(true)} aria-label={`Revoke ${apiKey.name}`}>
            Revoke
          </Button>
        )}
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : null}
    </li>
  );
}

function SkeletonRows() {
  return (
    <ul aria-busy="true" aria-label="Loading keys" className="divide-y divide-wire rounded-lg border border-wire">
      {[0, 1].map((i) => (
        <li key={i} className="flex flex-col gap-2 bg-panel px-4 py-3.5">
          <span className="h-3.5 w-40 animate-pulse rounded bg-white/5" />
          <span className="h-3 w-64 animate-pulse rounded bg-white/5" />
        </li>
      ))}
    </ul>
  );
}
