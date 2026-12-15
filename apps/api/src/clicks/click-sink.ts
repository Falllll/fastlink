export type Device = 'mobile' | 'desktop' | 'bot' | 'other';

/** One redirect, as recorded in the `clicks` table. Never contains a raw IP. */
export interface ClickEvent {
  linkId: string;
  clickedAt: Date;
  referrerHost: string | null;
  device: Device;
  /** sha256(daily salt + ip), or null when the IP is unknown. */
  ipHash: string | null;
}

/**
 * Where the redirect route sends clicks. `push` must be synchronous and must never throw into
 * the request: a full or broken sink drops the click, the redirect still succeeds. A queue-backed
 * adapter (BullMQ/Redis) can implement the same interface later.
 */
export interface ClickSink {
  push(event: ClickEvent): void;
  /** Write everything buffered so far. */
  flush(): Promise<void>;
  /** Stop timers and flush what is left (graceful shutdown). */
  close(): Promise<void>;
}
