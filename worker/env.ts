import type { Role } from "../shared/domain";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  /** Base64 AES-256 key that encrypts order forms (SSNs, card details, ID pictures). Secret. */
  ORDER_KEY?: string;
  /** Web Push: public key (base64url) and private key (JWK JSON, secret). */
  VAPID_PUBLIC?: string;
  VAPID_PRIVATE?: string;
  LOGIN_LIMITER?: RateLimit;
  TIMEZONE: string;
  /** Secret. Set in Cloudflare → midsouthhauling → Settings → Variables and Secrets. */
  ANTHROPIC_API_KEY?: string;
  /** Text alerts for new quote requests: Cloudflare email binding to the phone's carrier text address. */
  ALERT_EMAIL?: { send(msg: { from: string | { email: string; name?: string }; to: string; subject: string; text: string }): Promise<unknown> };
  /** e.g. 2563993967@vtext.com (must be a verified destination in Email Routing). */
  ALERT_TO?: string;
  /** Customer "we got your order" emails: Cloudflare Email Sending binding (any recipient). */
  CUSTOMER_EMAIL?: { send(msg: { from: string | { email: string; name?: string }; to: string; replyTo?: string; subject: string; text: string; html?: string }): Promise<unknown> };
  /** Customer texts through Twilio. Secrets, set on the worker in Cloudflare. */
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  /** The Twilio number texts come from, like +12565550123. */
  TWILIO_FROM?: string;
  /** shedsofanniston.com (WordPress). WP_USER + WP_APP_PASSWORD (an Application Password) are secrets set on the worker. */
  SOA_URL?: string;
  WP_USER?: string;
  WP_APP_PASSWORD?: string;
}

export interface SessionUser {
  id: string;
  name: string;
  username: string;
  role: Role;
  color: string;
  confirms_collections?: number;
  sees_inventory?: number;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
