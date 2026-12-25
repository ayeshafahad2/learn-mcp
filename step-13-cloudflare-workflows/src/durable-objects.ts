import { DurableObject } from "cloudflare:workers";

export interface DraftItem {
  productId: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export interface DraftOrder {
  draftId: string;
  customerId: string | null;
  items: DraftItem[];
  updatedAt: number;
}

interface RateLimitState {
  count: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

export const WRITE_LIMIT_PER_MINUTE = 20;
export const WRITE_LIMIT_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// Public RPC surface of UserState, used to type the durable object stub.
export interface UserStateStub {
  getDraft(): Promise<DraftOrder | null>;
  setDraft(draft: DraftOrder): Promise<void>;
  clearDraft(): Promise<void>;
  checkRateLimit(): Promise<RateLimitResult>;
  expireStaleDraft(now?: number): Promise<boolean>;
  getAlarmAt(): Promise<number | null>;
}

export class UserState extends DurableObject<Env> {
  private draft: DraftOrder | null = null;
  private rateLimit: RateLimitState = { count: 0, resetAt: 0 };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Load the stored state once, so every request to this named object sees
    // the same value and a fresh instance never starts from stale defaults.
    ctx.blockConcurrencyWhile(async () => {
      this.draft = (await ctx.storage.get<DraftOrder>("draft")) ?? null;
      const stored = await ctx.storage.get<RateLimitState>("rateLimit");
      if (stored) this.rateLimit = stored;
    });
  }

  async getDraft(): Promise<DraftOrder | null> {
    return this.draft;
  }

  async setDraft(draft: DraftOrder): Promise<void> {
    this.draft = draft;
    await this.ctx.storage.put("draft", draft);
    // One alarm per object is enough: if the draft is touched again the alarm
    // moves forward to the new expiry time (updatedAt + 24 hours).
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
  }

  async clearDraft(): Promise<void> {
    this.draft = null;
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.deleteAlarm();
  }

  async checkRateLimit(): Promise<RateLimitResult> {
    const now = Date.now();
    if (now >= this.rateLimit.resetAt) {
      this.rateLimit = { count: 0, resetAt: now + WRITE_LIMIT_WINDOW_MS };
    }
    if (this.rateLimit.count >= WRITE_LIMIT_PER_MINUTE) {
      return {
        allowed: false,
        remaining: 0,
        resetAt: this.rateLimit.resetAt,
        retryAfterSeconds: Math.max(1, Math.ceil((this.rateLimit.resetAt - now) / 1000)),
      };
    }
    this.rateLimit.count += 1;
    const snapshot = { ...this.rateLimit };
    await this.ctx.storage.put("rateLimit", snapshot);
    return {
      allowed: true,
      remaining: WRITE_LIMIT_PER_MINUTE - snapshot.count,
      resetAt: snapshot.resetAt,
      retryAfterSeconds: 0,
    };
  }

  async expireStaleDraft(now: number = Date.now()): Promise<boolean> {
    if (!this.draft) return false;
    if (now - this.draft.updatedAt < DRAFT_TTL_MS) return false;
    await this.clearDraft();
    return true;
  }

  async alarm(): Promise<void> {
    const cleared = await this.expireStaleDraft();
    if (!cleared && this.draft) {
      // The draft was touched after this alarm was set; reschedule it.
      await this.ctx.storage.setAlarm(this.draft.updatedAt + DRAFT_TTL_MS);
    }
  }

  async getAlarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }
}
