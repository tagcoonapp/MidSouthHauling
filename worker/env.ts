import type { Role } from "../shared/domain";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  LOGIN_LIMITER?: RateLimit;
  TIMEZONE: string;
  /** Secret. Set in Cloudflare → midsouthhauling → Settings → Variables and Secrets. */
  ANTHROPIC_API_KEY?: string;
  /** Text alerts for new quote requests: Cloudflare email binding to the phone's carrier text address. */
  ALERT_EMAIL?: { send(msg: { from: string | { email: string; name?: string }; to: string; subject: string; text: string }): Promise<unknown> };
  /** e.g. 2563993967@vtext.com (must be a verified destination in Email Routing). */
  ALERT_TO?: string;
}

export interface SessionUser {
  id: string;
  name: string;
  username: string;
  role: Role;
  color: string;
  confirms_collections?: number;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
