'use client';

import NextLink from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { Button, Wordmark } from './ui';

const NAV = [
  { href: '/links', label: 'Links' },
  { href: '/keys', label: 'API keys' },
];

/** Top bar shared by every signed-in page. */
export function AppHeader({ email }: { email?: string | null | undefined }) {
  const router = useRouter();
  const pathname = usePathname();

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.replace('/login');
  }

  return (
    <header className="border-b border-wire">
      <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-6 px-6">
        <div className="flex items-center gap-6">
          <NextLink href="/links">
            <Wordmark />
            <span className="sr-only"> home</span>
          </NextLink>
          <nav aria-label="Main" className="flex items-center gap-1">
            {NAV.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <NextLink
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`rounded-md px-2.5 py-1.5 text-sm transition-colors duration-150 ${
                    active ? 'text-text' : 'text-faint hover:text-dim'
                  }`}
                >
                  {item.label}
                </NextLink>
              );
            })}
          </nav>
        </div>
        <div className="flex items-center gap-3">
          {email ? <span className="hidden text-sm text-faint sm:inline">{email}</span> : null}
          <Button variant="quiet" onClick={logout}>
            Sign out
          </Button>
        </div>
      </div>
    </header>
  );
}
