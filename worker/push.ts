// Web Push (phone notifications to the home-screen app): VAPID sign-in (RFC 8292) and payload encryption (RFC 8291, aes128gcm).
// Keys: VAPID_PUBLIC (base64url, 65-byte P-256 point) is public; VAPID_PRIVATE (JWK JSON) is a secret.
import type { Env } from "./env";

const enc = new TextEncoder();
export const b64u = (u: Uint8Array) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const buf = (u: Uint8Array) => u as unknown as BufferSource;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", buf(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: buf(salt), info: buf(info) }, key, len * 8));
}

/** Encrypt one push message for a browser subscription (aes128gcm). `fixed` is only for the RFC test vector. */
export async function encryptPayload(payload: Uint8Array, uaPublicB64: string, authB64: string,
  fixed?: { asPrivate: CryptoKeyPair; salt: Uint8Array }): Promise<Uint8Array> {
  const uaPublic = unb64u(uaPublicB64);
  const auth = unb64u(authB64);
  const as = fixed?.asPrivate ?? (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", as.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", buf(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", buf(cek), "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(nonce) }, key, buf(cat(payload, new Uint8Array([2])))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct);
}

/** VAPID JWT for the push service's origin. */
export async function vapidAuth(env: Env, endpoint: string): Promise<string> {
  const jwk = JSON.parse(env.VAPID_PRIVATE!) as JsonWebKey;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const header = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://midsouthsheds.com" })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, buf(enc.encode(`${header}.${body}`))));
  return `vapid t=${header}.${body}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}

export const pushReady = (env: Env) => !!(env.VAPID_PUBLIC && env.VAPID_PRIVATE);
export interface PushMessage { title: string; body: string; url: string; tag?: string }

/** Send one message to every phone of these users. Dead subscriptions (404/410) are removed. Returns how many were delivered. */
export async function pushToUsers(env: Env, userIds: string[], msg: PushMessage): Promise<number> {
  if (!pushReady(env) || !userIds.length) return 0;
  const { results } = await env.DB.prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id IN (${userIds.map(() => "?").join(",")})`)
    .bind(...userIds).all<{ id: string; endpoint: string; p256dh: string; auth: string }>();
  let sent = 0;
  for (const s of results) {
    try {
      const body = await encryptPayload(enc.encode(JSON.stringify(msg)), s.p256dh, s.auth);
      const res = await fetch(s.endpoint, {
        method: "POST",
        headers: { Authorization: await vapidAuth(env, s.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "high" },
        body: buf(body) as BodyInit,
      });
      if (res.status === 404 || res.status === 410) await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(s.id).run();
      else if (res.ok) { sent++; await env.DB.prepare("UPDATE push_subscriptions SET last_ok_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(s.id).run(); }
      else console.error("push", res.status, (await res.text()).slice(0, 200));
    } catch (e) { console.error("push", e); }
  }
  return sent;
}

/** Everyone who gets a phone notification for new orders. */
export async function pushNewOrder(env: Env, msg: PushMessage): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id FROM users WHERE push_orders = 1 AND active = 1").all<{ id: string }>();
  return pushToUsers(env, results.map((r) => r.id), msg);
}
