import { Hono } from "hono";
import { requireUser } from "./auth";
import type { AppEnv } from "./env";
import { authRoutes } from "./routes/auth";
import { jobRoutes, listRoutes, photoRoutes } from "./routes/jobs";
import { teamRoutes } from "./routes/team";
import { pricingRoutes } from "./routes/pricing";
import { importRoutes } from "./routes/import";
import { noteRoutes } from "./routes/notes";
import { schedulingNoteRoutes } from "./routes/scheduling-notes";
import { routeRoutes } from "./routes/route";
import { weatherRoutes } from "./routes/weather";
import { inquiryRoutes, publicInquiryRoutes } from "./routes/inquiries";
import { accountingRoutes, fuelRoutes, truckCostRoutes } from "./routes/accounting";
import { notifyRoutes } from "./routes/notify";
import { inventoryRoutes, writeMissingListings } from "./routes/inventory";
import { daysOffRoutes } from "./routes/days-off";
import { missedRoutes } from "./routes/missed";
import { farRoutes } from "./routes/far";
import { cornerRoutes } from "./routes/corner";
import { orderLinkRoutes, orderRoutes, publicOrderRoutes } from "./routes/orders";
import { pushRoutes } from "./routes/push";
import { sendNoteReminders } from "./routes/scheduling-notes";
import { handleTaskEmail } from "./task-email";
import { retryTakeDowns, sweepInventoryTasks } from "./inventory";
import { serveStatic } from "./static";
import { remindDriversToSubmit, rollOverMissedJobs } from "./rollover";
import { runPayday } from "./payday";
import { catchUpNotify } from "./notify";
import type { Env } from "./env";

const app = new Hono<AppEnv>().basePath("/api");

app.use("*", async (c, next) => {
  await next();
  c.header("x-content-type-options", "nosniff");
  c.header("referrer-policy", "same-origin");
  if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
});

// Everything except sign-in/setup needs a signed-in user. (/me checks for itself.)
const PUBLIC = new Set(["/api/setup", "/api/login", "/api/logout", "/api/me", "/api/me/password", "/api/public/inquiries"]);
app.use("*", (c, next) => (PUBLIC.has(c.req.path) || c.req.path.startsWith("/api/public/orders/") ? next() : requireUser(c, next)));

app.route("/", authRoutes);
app.route("/team", teamRoutes);
app.route("/pricing", pricingRoutes);
app.route("/import", importRoutes);
app.route("/notes", noteRoutes);
app.route("/scheduling-notes", schedulingNoteRoutes);
app.route("/route", routeRoutes);
app.route("/weather", weatherRoutes);
app.route("/public/inquiries", publicInquiryRoutes);
app.route("/inquiries", inquiryRoutes);
app.route("/fuel", fuelRoutes);
app.route("/truck-costs", truckCostRoutes);
app.route("/accounting", accountingRoutes);
app.route("/notify", notifyRoutes);
app.route("/inventory", inventoryRoutes);
app.route("/days-off", daysOffRoutes);
app.route("/missed", missedRoutes);
app.route("/far-deliveries", farRoutes);
app.route("/corner", cornerRoutes);
app.route("/public/orders", publicOrderRoutes);
app.route("/orders", orderRoutes);
app.route("/order-links", orderLinkRoutes);
app.route("/push", pushRoutes);
app.route("/jobs", jobRoutes);
app.route("/photos", photoRoutes);
app.route("/", listRoutes);

app.notFound((c) => c.json({ error: "Not found." }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Something went wrong. Try again." }, 500);
});

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const path = new URL(req.url).pathname;
    if (path === "/api" || path.startsWith("/api/")) return app.fetch(req, env, ctx);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    return serveStatic(req);
  },
  // Nightly (just after midnight Central): unsubmitted jobs from past days go back to the pipeline.
  // Friday 11:59 PM Central (04:59 or 05:59 UTC Saturday, by daylight saving): the weekly driver payout. It runs once per Friday;
  // the nightly run catches it up if it was missed.
  // NetSuite task emails forwarded to tasks@midsouthsheds.com: add a placeholder job.
  async email(message: ForwardableEmailMessage, env: Env) {
    await handleTaskEmail(message, env).catch((e) => console.error("task email", e));
  },
  scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    // 6 PM Central (23:01 or 00:01 UTC by daylight saving): text drivers who haven't sent today's jobs in.
    if (event.cron === "1 23 * * *" || event.cron === "1 0 * * *") { ctx.waitUntil(remindDriversToSubmit(env).then((n) => n && console.log(`reminded ${n} drivers`)).catch((e) => console.error("driver reminders", e))); return; }
    if (event.cron === "10 6 * * *") ctx.waitUntil(rollOverMissedJobs(env).then((n) => console.log(`rolled ${n} missed jobs back to the pipeline`)));
    if (event.cron === "5 14 * * *") { ctx.waitUntil(sendNoteReminders(env).then((n) => n && console.log(`texted ${n} reminders`)).catch((e) => console.error("reminders failed", e))); ctx.waitUntil(writeMissingListings(env).then((n) => n && console.log(`wrote ${n} listings`)).catch((e) => console.error("listings failed", e))); ctx.waitUntil(sweepInventoryTasks(env).then(() => retryTakeDowns(env)).catch((e) => console.error("take-downs failed", e))); ctx.waitUntil(catchUpNotify(env).then((n) => console.log(`messaged ${n} customers`)).catch((e) => console.error("notify failed", e))); return; }
    ctx.waitUntil(runPayday(env).catch((e) => console.error("payday failed", e)));
  },
} satisfies ExportedHandler<Env>;
