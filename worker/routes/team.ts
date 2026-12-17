import { Hono } from "hono";
import { DRIVER_COLORS, isRole, type TeamMember } from "../../shared/domain";
import { endAllSessionsFor, hashPassword, newId, requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { geocodeAddress } from "../geocode";
import { cleanUsername, MIN_PASSWORD } from "./auth";

export const teamRoutes = new Hono<AppEnv>();

interface UserRow {
  id: string;
  name: string;
  username: string;
  role: string;
  color: string;
  active: number;
  pay_haul_pct: number | null;
  confirms_collections?: number;
  sees_inventory?: number;
  pay_repo_pct: number | null;
  home_address: string;
  home_lat: number | null;
  home_lng: number | null;
  phone?: string;
}

const toMember = (r: UserRow): TeamMember => ({
  id: r.id,
  name: r.name,
  username: r.username,
  role: r.role as TeamMember["role"],
  color: r.color,
  active: !!r.active,
  payHaulPct: r.pay_haul_pct,
  confirmsCollections: !!r.confirms_collections,
  seesInventory: r.sees_inventory ?? 0,
  payRepoPct: r.pay_repo_pct,
  homeAddress: r.home_address ?? "",
  homeLat: r.home_lat,
  homeLng: r.home_lng,
  phone: r.phone ?? "",
});

const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);

/** Office roles need the driver list to schedule; only the scheduler sees usernames of everyone. */
teamRoutes.get("/", requirePermission("editSchedule"), async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, username, role, color, active, pay_haul_pct, pay_repo_pct, home_address, home_lat, home_lng, confirms_collections, sees_inventory, phone FROM users ORDER BY active DESC, role, name",
  ).all<UserRow>();
  return c.json(results.map(toMember));
});

teamRoutes.post("/", requirePermission("manageTeam"), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const username = cleanUsername(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  if (!name || !username) return c.json({ error: "Enter a name and a username (letters and numbers, no spaces)." }, 400);
  if (!isRole(body.role)) return c.json({ error: "Pick a role." }, 400);
  if (password.length < MIN_PASSWORD) return c.json({ error: `Password must be at least ${MIN_PASSWORD} characters.` }, 400);
  let color = isColor(body.color) ? body.color : null;
  if (!color) {
    const { results } = await c.env.DB.prepare("SELECT color FROM users WHERE role = 'driver'").all<{ color: string }>();
    const used = new Set(results.map((r) => r.color));
    color = DRIVER_COLORS.find((x) => !used.has(x)) ?? DRIVER_COLORS[0]!;
  }
  const { hash, salt } = await hashPassword(password);
  const id = newId();
  try {
    await c.env.DB.prepare(
      "INSERT INTO users (id, name, username, role, color, password_hash, password_salt) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, name, username, body.role, color, hash, salt)
      .run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) return c.json({ error: "That username is taken." }, 409);
    throw e;
  }
  const row = await c.env.DB.prepare("SELECT id, name, username, role, color, active, pay_haul_pct, pay_repo_pct, home_address, home_lat, home_lng, confirms_collections, sees_inventory, phone FROM users WHERE id = ?").bind(id).first<UserRow>();
  return c.json(toMember(row!), 201);
});

teamRoutes.patch("/:id", requirePermission("manageTeam"), async (c) => {
  const id = c.req.param("id");
  const me = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (typeof body.name === "string" && body.name.trim()) { sets.push("name = ?"); vals.push(body.name.trim()); }
  if (isColor(body.color)) { sets.push("color = ?"); vals.push(body.color); }
  if (body.role !== undefined) {
    if (!isRole(body.role)) return c.json({ error: "Pick a role." }, 400);
    if (id === me.id && body.role !== "scheduler") return c.json({ error: "You can't remove your own scheduler access." }, 400);
    sets.push("role = ?"); vals.push(body.role);
  }
  if (typeof body.active === "boolean") {
    if (id === me.id && !body.active) return c.json({ error: "You can't turn off your own account." }, 400);
    sets.push("active = ?"); vals.push(body.active ? 1 : 0);
  }
  if (typeof body.confirmsCollections === "boolean") { sets.push("confirms_collections = ?"); vals.push(body.confirmsCollections ? 1 : 0); }
  if ([0, 1, 2].includes(body.seesInventory)) { sets.push("sees_inventory = ?"); vals.push(body.seesInventory); }
  for (const [k, col] of [["payHaulPct", "pay_haul_pct"], ["payRepoPct", "pay_repo_pct"]] as const) {
    if (body[k] === undefined) continue;
    const v = body[k] === null || body[k] === "" ? null : Number(body[k]);
    if (v !== null && !(Number.isFinite(v) && v >= 0 && v <= 100)) return c.json({ error: "Pay must be a percent from 0 to 100." }, 400);
    sets.push(`${col} = ?`); vals.push(v);
  }
  if (typeof body.phone === "string") { sets.push("phone = ?"); vals.push(body.phone.replace(/[^\d+]/g, "").slice(0, 20)); }
  if (typeof body.homeAddress === "string") {
    const addr = body.homeAddress.trim().slice(0, 200);
    const hit = addr ? await geocodeAddress(addr, "").catch(() => null) : null;
    if (addr && !hit) return c.json({ error: "Couldn't find that home address on the map. Try adding the town and state (e.g. Weaver, AL)." }, 400);
    sets.push("home_address = ?", "home_lat = ?", "home_lng = ?"); vals.push(addr, hit?.lat ?? null, hit?.lng ?? null);
  }
  let resetPassword = false;
  if (typeof body.password === "string" && body.password) {
    if (body.password.length < MIN_PASSWORD) return c.json({ error: `Password must be at least ${MIN_PASSWORD} characters.` }, 400);
    const { hash, salt } = await hashPassword(body.password);
    sets.push("password_hash = ?", "password_salt = ?"); vals.push(hash, salt);
    resetPassword = true;
  }
  if (!sets.length) return c.json({ error: "Nothing to change." }, 400);
  const res = await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, id).run();
  if (!res.meta.changes) return c.json({ error: "Not found." }, 404);
  if (resetPassword || body.active === false) await endAllSessionsFor(c.env.DB, id);
  const row = await c.env.DB.prepare("SELECT id, name, username, role, color, active, pay_haul_pct, pay_repo_pct, home_address, home_lat, home_lng, confirms_collections, sees_inventory, phone FROM users WHERE id = ?").bind(id).first<UserRow>();
  return c.json(toMember(row!));
});
