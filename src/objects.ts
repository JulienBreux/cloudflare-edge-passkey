import { DurableObject } from "cloudflare:workers";

const CEREMONY_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;

export type CeremonyState =
  | { kind: "register"; challenge: string; userId: string; username: string }
  | { kind: "login"; challenge: string };

/**
 * One object per WebAuthn ceremony. It exists to make a challenge single-use:
 * two concurrent verifications reach the same object, and only one gets the state.
 */
export class Ceremony extends DurableObject<Env> {
  async start(state: CeremonyState): Promise<void> {
    this.ctx.storage.kv.put("state", { ...state, expiresAt: Date.now() + CEREMONY_TTL_MS });
    await this.ctx.storage.setAlarm(Date.now() + CEREMONY_TTL_MS);
  }

  /** Reads and deletes with no await in between, so it cannot interleave. */
  consume(): CeremonyState | null {
    const state = this.ctx.storage.kv.get<CeremonyState & { expiresAt: number }>("state");
    if (!state) return null;
    this.ctx.storage.kv.delete("state");
    return state.expiresAt > Date.now() ? state : null;
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

interface StoredSession {
  hash: Uint8Array;
  createdAt: number;
  expiresAt: number;
  userAgent: string;
}

export interface SessionInfo {
  id: string;
  createdAt: number;
  expiresAt: number;
  userAgent: string;
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/**
 * One object per user, holding all of that user's sessions. Every check goes
 * through it, so a revoked session is refused from the very next request.
 */
export class UserSessions extends DurableObject<Env> {
  async create(userAgent: string): Promise<{ id: string; secret: string }> {
    const id = crypto.randomUUID();
    const secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const now = Date.now();
    // Only the hash is stored: reading the storage does not yield usable cookies.
    const session: StoredSession = {
      hash: await sha256(secret),
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
      userAgent: userAgent.slice(0, 200),
    };
    this.ctx.storage.kv.put(`session:${id}`, session);
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(session.expiresAt);
    }
    return { id, secret };
  }

  async verify(id: string, secret: string): Promise<boolean> {
    const given = await sha256(secret);
    const session = this.ctx.storage.kv.get<StoredSession>(`session:${id}`);
    if (!session || session.expiresAt <= Date.now()) return false;
    return crypto.subtle.timingSafeEqual(given, session.hash);
  }

  list(): SessionInfo[] {
    const now = Date.now();
    return this.entries()
      .filter(([, s]) => s.expiresAt > now)
      .map(([key, s]) => ({
        id: key.slice("session:".length),
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        userAgent: s.userAgent,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  revoke(id: string): boolean {
    return this.ctx.storage.kv.delete(`session:${id}`);
  }

  revokeAll(): void {
    for (const [key] of this.entries()) this.ctx.storage.kv.delete(key);
  }

  /** Purges expired sessions, then sleeps until the next expiry. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    let next = Infinity;
    for (const [key, s] of this.entries()) {
      if (s.expiresAt <= now) this.ctx.storage.kv.delete(key);
      else next = Math.min(next, s.expiresAt);
    }
    if (next === Infinity) await this.ctx.storage.deleteAll();
    else await this.ctx.storage.setAlarm(next);
  }

  private entries(): [string, StoredSession][] {
    return [...this.ctx.storage.kv.list<StoredSession>({ prefix: "session:" })];
  }
}

/** One object per client network: an exact fixed-window counter. */
export class RateLimiter extends DurableObject<Env> {
  /** Returns 0 when allowed, otherwise the number of seconds to wait. */
  async hit(limit: number, windowMs: number): Promise<number> {
    const now = Date.now();
    const current = this.ctx.storage.kv.get<{ count: number; resetAt: number }>("window");
    if (!current || current.resetAt <= now) {
      this.ctx.storage.kv.put("window", { count: 1, resetAt: now + windowMs });
      await this.ctx.storage.setAlarm(now + windowMs);
      return 0;
    }
    // Once blocked, stop writing: an attack should not cost storage operations.
    if (current.count >= limit) return Math.ceil((current.resetAt - now) / 1000);
    this.ctx.storage.kv.put("window", { ...current, count: current.count + 1 });
    return 0;
  }

  override async alarm(): Promise<void> {
    const current = this.ctx.storage.kv.get<{ resetAt: number }>("window");
    if (current && current.resetAt > Date.now()) await this.ctx.storage.setAlarm(current.resetAt);
    else await this.ctx.storage.deleteAll();
  }
}
