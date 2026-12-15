import { createHash, randomBytes } from 'node:crypto';

/**
 * Hashes visitor IPs with a random salt that changes every UTC day, so unique visitors can be
 * counted per day but a hash cannot be linked across days or reversed by brute force once the
 * salt is gone. The salt lives only in memory: it is never stored, and a restart starts a new one
 * (visitors seen before and after a restart on the same day count twice).
 */
export class DailyIpHasher {
  private day = '';
  private salt: Buffer = Buffer.alloc(0);

  constructor(private readonly now: () => Date = () => new Date()) {}

  hash(ip: string | undefined): string | null {
    if (!ip) return null;
    const today = this.now().toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.salt = randomBytes(32);
    }
    return createHash('sha256').update(this.salt).update(ip).digest('hex');
  }
}
