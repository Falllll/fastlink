import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal';

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'quiet' }) {
  const look =
    variant === 'primary'
      ? 'bg-signal text-signal-ink font-semibold hover:brightness-110'
      : 'text-dim hover:text-text hover:bg-white/5';
  return (
    <button
      {...props}
      className={`inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm transition-[filter,background-color,color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 ${focusRing} ${look} ${className}`}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-dim">
        {label}
        {hint ? <span className="ml-1.5 font-normal text-faint">{hint}</span> : null}
      </span>
      {children}
    </label>
  );
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`h-9 w-full rounded-md border border-wire bg-well px-3 text-sm text-text placeholder:text-faint hover:border-wire-strong ${focusRing} ${className}`}
    />
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-md border border-fault/30 bg-fault/10 px-3 py-2 text-sm text-fault">
      {children}
    </p>
  );
}

/** The wordmark: the "fl/" path prefix every short link starts with. */
export function Wordmark() {
  return (
    <span className="font-mono text-sm font-semibold tracking-tight">
      <span className="text-signal">fl/</span>
      <span className="text-text">fastlink</span>
    </span>
  );
}
