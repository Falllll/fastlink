'use client';

import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createLinkSchema, type Link, type LinkPage, type User } from '@fastlink/shared';
import { api, ApiError } from '@/lib/api';
import { AppHeader } from './app-header';
import { Button, ErrorNote, Field, Input } from './ui';

type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' };

export function LinksDashboard() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [freshId, setFreshId] = useState<string | null>(null);

  const handleError = useCallback(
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
    (async () => {
      try {
        const [me, page] = await Promise.all([api<User>('/api/me'), api<LinkPage>('/api/links?limit=25')]);
        if (cancelled) return;
        setUser(me);
        setLinks(page.links);
        setNextCursor(page.nextCursor);
        setLoad({ status: 'ready' });
      } catch (err) {
        if (!cancelled) setLoad({ status: 'error', message: handleError(err) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handleError]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api<LinkPage>(`/api/links?limit=25&cursor=${encodeURIComponent(nextCursor)}`);
      setLinks((prev) => [...prev, ...page.links]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setLoad({ status: 'error', message: handleError(err) });
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div className="min-h-dvh">
      <AppHeader email={user?.email} />

      <main className="mx-auto flex max-w-4xl flex-col gap-10 px-6 py-10">
        <CreateLink
          onCreated={(link) => {
            setLinks((prev) => [link, ...prev]);
            setFreshId(link.id);
          }}
          onError={handleError}
        />

        <section aria-labelledby="links-heading" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <h2 id="links-heading" className="text-xs font-medium tracking-wider text-faint uppercase">
              Your links
            </h2>
            {load.status === 'ready' && links.length > 0 ? (
              <span className="text-xs text-faint tabular-nums">
                {links.length}
                {nextCursor ? '+' : ''} total
              </span>
            ) : null}
          </div>

          {load.status === 'loading' ? <SkeletonRows /> : null}
          {load.status === 'error' ? <ErrorNote>{load.message}</ErrorNote> : null}
          {load.status === 'ready' && links.length === 0 ? (
            <div className="rounded-lg border border-dashed border-wire px-6 py-12 text-center">
              <p className="text-sm text-dim">No links yet.</p>
              <p className="mt-1 text-sm text-faint">Paste a long URL above to get your first short link.</p>
            </div>
          ) : null}
          {links.length > 0 ? (
            <ul className="divide-y divide-wire overflow-hidden rounded-lg border border-wire">
              {links.map((link) => (
                <LinkRow key={link.id} link={link} fresh={link.id === freshId} />
              ))}
            </ul>
          ) : null}
          {nextCursor ? (
            <Button variant="quiet" onClick={loadMore} disabled={loadingMore} className="self-center">
              {loadingMore ? 'Loading…' : 'Load more'}
            </Button>
          ) : null}
        </section>
      </main>
    </div>
  );
}

function CreateLink({ onCreated, onError }: { onCreated: (l: Link) => void; onError: (e: unknown) => string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const alias = String(form.get('alias') ?? '').trim();
    const expires = String(form.get('expiresAt') ?? '');
    const input = {
      targetUrl: String(form.get('targetUrl') ?? ''),
      ...(alias ? { alias } : {}),
      // datetime-local is in the browser's zone; the API stores UTC.
      ...(expires ? { expiresAt: new Date(expires).toISOString() } : {}),
    };
    const parsed = createLinkSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue ? `${String(issue.path[0] ?? 'input')} ${issue.message}` : 'Invalid input');
      return;
    }
    setPending(true);
    setError(null);
    try {
      onCreated(await api<Link>('/api/links', { method: 'POST', body: parsed.data }));
      formEl.reset();
    } catch (err) {
      setError(onError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="create-heading" className="flex flex-col gap-4">
      <h1 id="create-heading" className="text-2xl font-semibold tracking-tight">
        Shorten a link
      </h1>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-lg border border-wire bg-panel p-4">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="targetUrl">
            Long URL
          </label>
          <Input
            id="targetUrl"
            name="targetUrl"
            type="url"
            inputMode="url"
            placeholder="https://example.com/a/very/long/path?with=params"
            required
            autoFocus
            className="h-11 font-mono text-[15px]"
          />
          <Button type="submit" disabled={pending} className="h-11 shrink-0 px-5">
            {pending ? 'Shortening…' : 'Shorten'}
          </Button>
        </div>
        <details className="group">
          <summary className="cursor-pointer list-none text-xs text-faint select-none hover:text-dim">
            <span className="inline-block transition-transform duration-150 group-open:rotate-90">›</span> Custom alias
            &amp; expiry
          </summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="Custom alias" hint="4–32 chars: a–z, 0–9, - _">
              <Input name="alias" placeholder="spring-sale" autoComplete="off" className="font-mono" />
            </Field>
            <Field label="Expires" hint="optional, your local time">
              <Input name="expiresAt" type="datetime-local" />
            </Field>
          </div>
        </details>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </form>
    </section>
  );
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function LinkRow({ link, fresh }: { link: Link; fresh: boolean }) {
  const [copied, setCopied] = useState(false);
  const expired = link.expiresAt !== null && Date.parse(link.expiresAt) <= Date.now();
  const target = displayTarget(link.targetUrl);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link.shortUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (insecure origin); the link text stays selectable.
    }
  }

  return (
    <li className={`flex items-center gap-4 px-4 py-3 ${fresh ? 'bg-signal/[0.06]' : 'bg-panel'}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2 font-mono text-sm">
          <a
            href={link.shortUrl}
            target="_blank"
            rel="noreferrer"
            className={`shrink-0 font-semibold hover:underline ${expired ? 'text-faint line-through' : 'text-signal'}`}
          >
            {link.code}
          </a>
          <span aria-hidden className="shrink-0 text-faint">
            ⟶
          </span>
          <span className="truncate text-dim" title={link.targetUrl}>
            {target}
          </span>
        </div>
        <div className="flex gap-3 text-xs text-faint">
          <span>{dateFmt.format(new Date(link.createdAt))}</span>
          {link.isCustom ? <span>custom</span> : null}
          {link.expiresAt ? (
            <span className={expired ? 'text-fault' : undefined}>
              {expired ? 'expired' : 'expires'} {dateTimeFmt.format(new Date(link.expiresAt))}
            </span>
          ) : null}
        </div>
      </div>
      <NextLink
        href={`/links/${link.id}`}
        className="group flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm text-dim tabular-nums transition-colors duration-150 hover:bg-white/5 hover:text-text"
      >
        {/* Accessible name = the visible text plus a hidden suffix: "12 clicks, stats for abc123". */}
        {link.totalClicks.toLocaleString()}
        <span className="sr-only text-faint sm:not-sr-only">
          {' clicks'}
          <span className="sr-only">, stats for {link.code}</span>
        </span>
        <span aria-hidden className="text-faint transition-transform duration-150 group-hover:translate-x-0.5">
          ›
        </span>
      </NextLink>
      <Button variant="quiet" onClick={copy} aria-label={`Copy ${link.shortUrl}`} className="w-20">
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </li>
  );
}

function displayTarget(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function SkeletonRows() {
  return (
    <ul aria-busy="true" aria-label="Loading links" className="divide-y divide-wire rounded-lg border border-wire">
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex flex-col gap-2 bg-panel px-4 py-3.5">
          <span className="h-3.5 w-64 animate-pulse rounded bg-white/5" />
          <span className="h-3 w-24 animate-pulse rounded bg-white/5" />
        </li>
      ))}
    </ul>
  );
}
