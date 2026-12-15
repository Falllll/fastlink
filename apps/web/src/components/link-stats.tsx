'use client';

import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { addDays, utcDay, type DeviceCounts, type Link, type LinkStats, type User } from '@fastlink/shared';
import { api, ApiError } from '@/lib/api';
import { AppHeader } from './app-header';
import { BarChart, formatDay } from './bar-chart';
import { Button, ErrorNote } from './ui';

type Range = 7 | 30;
type Load<T> = { status: 'loading' } | { status: 'error'; message: string; notFound?: boolean } | { status: 'ready'; data: T };

export function LinkStatsView({ id }: { id: string }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [link, setLink] = useState<Load<Link>>({ status: 'loading' });
  const [stats, setStats] = useState<Load<LinkStats>>({ status: 'loading' });
  const [range, setRange] = useState<Range>(7);
  const [includeBots, setIncludeBots] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace('/login');
      return {
        status: 'error' as const,
        message: err instanceof ApiError ? err.message : 'Something went wrong',
        notFound: err instanceof ApiError && err.status === 404,
      };
    },
    [router],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([api<User>('/api/me'), api<Link>(`/api/links/${id}`)])
      .then(([me, l]) => {
        if (cancelled) return;
        setUser(me);
        setLink({ status: 'ready', data: l });
      })
      .catch((err: unknown) => !cancelled && setLink(fail(err)));
    return () => {
      cancelled = true;
    };
  }, [id, fail, attempt]);

  useEffect(() => {
    let cancelled = false;
    setStats((s) => (s.status === 'ready' ? s : { status: 'loading' }));
    const to = utcDay(new Date());
    const qs = new URLSearchParams({ from: addDays(to, -(range - 1)), to, includeBots: String(includeBots) });
    api<LinkStats>(`/api/links/${id}/stats?${qs}`)
      .then((data) => !cancelled && setStats({ status: 'ready', data }))
      .catch((err: unknown) => !cancelled && setStats(fail(err)));
    return () => {
      cancelled = true;
    };
  }, [id, range, includeBots, fail, attempt]);

  const notFound = (link.status === 'error' && link.notFound) || (stats.status === 'error' && stats.notFound);

  return (
    <div className="min-h-dvh">
      <AppHeader email={user?.email} />
      <main className="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-8">
        <NextLink href="/links" className="w-fit text-xs text-faint transition-colors hover:text-dim">
          ‹ All links
        </NextLink>

        {notFound ? (
          <div className="rounded-lg border border-dashed border-wire px-6 py-12 text-center">
            <p className="text-sm text-dim">Link not found.</p>
            <p className="mt-1 text-sm text-faint">It may have been deleted, or it belongs to another account.</p>
          </div>
        ) : (
          <>
            <LinkHeading link={link} />
            <section aria-labelledby="clicks-heading" className="flex flex-col gap-5 rounded-lg border border-wire bg-panel p-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-col gap-1">
                  <h2 id="clicks-heading" className="text-xs font-medium tracking-wider text-faint uppercase">
                    Clicks · last {range} days
                  </h2>
                  <p className="text-4xl font-semibold tracking-tight tabular-nums">
                    {stats.status === 'ready' ? stats.data.totals.clicks.toLocaleString() : '—'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <BotSwitch checked={includeBots} onChange={setIncludeBots} />
                  <RangeToggle value={range} onChange={setRange} />
                </div>
              </div>

              {stats.status === 'loading' ? <ChartSkeleton /> : null}
              {stats.status === 'error' ? (
                <div className="flex items-center justify-between gap-4">
                  <ErrorNote>{stats.message}</ErrorNote>
                  <Button variant="quiet" onClick={() => setAttempt((n) => n + 1)}>
                    Retry
                  </Button>
                </div>
              ) : null}
              {stats.status === 'ready' ? (
                <>
                  <BarChart days={stats.data.daily} liveDay={utcDay(new Date())} />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-faint">
                    <span>
                      Days are UTC · {formatDay(stats.data.from)} – {formatDay(stats.data.to)}
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span aria-hidden className="inline-block size-2.5 rounded-[2px] border border-signal bg-signal/15" />
                      today, still counting
                    </span>
                  </div>
                  {stats.data.totals.clicks === 0 ? (
                    <p className="text-sm text-faint">
                      No {includeBots ? '' : 'human '}clicks in this range yet. Share the short link and they show up here
                      within a few seconds.
                    </p>
                  ) : null}
                </>
              ) : null}
            </section>

            {stats.status === 'ready' && (stats.data.totals.clicks > 0 || stats.data.devices.bot > 0) ? (
              <div className="grid gap-8 sm:grid-cols-2">
                <Devices devices={stats.data.devices} />
                <Referrers referrers={stats.data.topReferrers} />
              </div>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}

function LinkHeading({ link }: { link: Load<Link> }) {
  if (link.status === 'loading') {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        <span className="h-7 w-48 animate-pulse rounded bg-white/5" />
        <span className="h-4 w-80 animate-pulse rounded bg-white/5" />
      </div>
    );
  }
  if (link.status === 'error') return <ErrorNote>{link.message}</ErrorNote>;
  const l = link.data;
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="font-mono text-2xl font-semibold tracking-tight">
        <a href={l.shortUrl} target="_blank" rel="noreferrer" className="text-signal hover:underline">
          {l.shortUrl.replace(/^https?:\/\//, '')}
        </a>
      </h1>
      <p className="flex min-w-0 items-center gap-2 font-mono text-sm text-dim">
        <span aria-hidden className="text-faint">
          ⟶
        </span>
        <span className="truncate" title={l.targetUrl}>
          {l.targetUrl}
        </span>
      </p>
      <p className="text-xs text-faint tabular-nums">{l.totalClicks.toLocaleString()} clicks all time, bots included</p>
    </div>
  );
}

function RangeToggle({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div role="group" aria-label="Range" className="flex rounded-md border border-wire bg-well p-0.5">
      {([7, 30] as const).map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => onChange(r)}
          className={`h-7 rounded-[5px] px-3 font-mono text-xs transition-colors duration-150 ${
            value === r ? 'bg-white/10 text-text' : 'text-faint hover:text-dim'
          }`}
        >
          {r}d
        </button>
      ))}
    </div>
  );
}

function BotSwitch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex h-8 items-center gap-2 rounded-md px-2 text-xs text-dim transition-colors hover:text-text"
    >
      <span
        aria-hidden
        className={`relative h-4 w-7 rounded-full border transition-colors duration-150 ${
          checked ? 'border-signal bg-signal/25' : 'border-wire-strong bg-well'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 size-2.5 rounded-full transition-transform duration-150 ${
            checked ? 'translate-x-3 bg-signal' : 'bg-faint'
          }`}
        />
      </span>
      Include bots
    </button>
  );
}

const DEVICE_ORDER: { key: keyof DeviceCounts; label: string; tone: string }[] = [
  { key: 'desktop', label: 'Desktop', tone: 'bg-signal' },
  { key: 'mobile', label: 'Mobile', tone: 'bg-signal/55' },
  { key: 'other', label: 'Other', tone: 'bg-dim/50' },
  { key: 'bot', label: 'Bots', tone: 'bg-faint/40' },
];

function Devices({ devices }: { devices: DeviceCounts }) {
  const total = DEVICE_ORDER.reduce((n, d) => n + devices[d.key], 0);
  return (
    <section aria-labelledby="devices-heading" className="flex flex-col gap-3">
      <h2 id="devices-heading" className="text-xs font-medium tracking-wider text-faint uppercase">
        Devices
      </h2>
      <div className="flex h-2 overflow-hidden rounded-full bg-well" aria-hidden>
        {DEVICE_ORDER.map((d) =>
          devices[d.key] > 0 ? (
            <span key={d.key} className={`${d.tone} border-r border-ink last:border-r-0`} style={{ width: `${(devices[d.key] / total) * 100}%` }} />
          ) : null,
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
        {DEVICE_ORDER.map((d) => (
          <div key={d.key} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-2 text-dim">
              <span aria-hidden className={`size-2 rounded-full ${d.tone}`} />
              {d.label}
            </dt>
            <dd className="text-text tabular-nums">
              {devices[d.key].toLocaleString()}
              <span className="ml-1.5 text-xs text-faint">{total ? Math.round((devices[d.key] / total) * 100) : 0}%</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-faint">Always includes bots, so you can see how much traffic they are.</p>
    </section>
  );
}

function Referrers({ referrers }: { referrers: LinkStats['topReferrers'] }) {
  const max = referrers[0]?.clicks ?? 0;
  return (
    <section aria-labelledby="referrers-heading" className="flex flex-col gap-3">
      <h2 id="referrers-heading" className="text-xs font-medium tracking-wider text-faint uppercase">
        Top referrers
      </h2>
      {referrers.length === 0 ? (
        <p className="text-sm text-faint">No referrers: visits came from direct opens, apps or privacy-strict browsers.</p>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {referrers.map((r) => (
            <li key={r.host} className="relative flex items-center justify-between gap-3 rounded px-2 py-1 text-sm">
              <span aria-hidden className="absolute inset-y-0 left-0 rounded bg-signal/[0.08]" style={{ width: `${(r.clicks / max) * 100}%` }} />
              <span className="relative truncate font-mono text-dim">{r.host}</span>
              <span className="relative text-text tabular-nums">{r.clicks.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ChartSkeleton() {
  return <div aria-busy="true" aria-label="Loading stats" className="h-52 animate-pulse rounded bg-white/[0.03]" />;
}
