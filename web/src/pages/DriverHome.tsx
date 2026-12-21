import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, useNavigate } from "react-router-dom";
import type { CalendarNote, DriverJob, Me } from "../../../shared/domain";
import { api } from "../api";
import { CallPill, JobTypePill, StagePill, TeamHaulBanner, ThemeToggle } from "../components/bits";
import { addDays, fmtDateTime, fmtDay, appleMapsUrl, weekStart, addressLine } from "../util";
import { centroid, useWeather, WeatherBadge } from "../weather";
import { CollectBanners } from "../components/CashCollections";

type Tab = "today" | "week" | "log";

export function DriverShell({ me, children }: { me: Me; children: React.ReactNode }) {
  const qc = useQueryClient();
  return (
    <div className="phone-app">
      <header className="ptop">
        <div className="row">
          <div>
            <div className="muted-light small">Midsouth Hauling</div>
            <h1>{me.name}</h1>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Link to="/account" className="chip-light">Account</Link>
            <ThemeToggle className="chip-light" />
            <button
              className="chip-light"
              onClick={async () => { await api.post("/logout"); qc.clear(); location.href = "/"; }}
            >
              Sign out
            </button>
          </div>
        </div>
      </header>
      <nav className="tabs">
        <NavLink to="/" end>Today</NavLink>
        <NavLink to="/week">This week</NavLink>
        <NavLink to="/log">My log</NavLink>
        <NavLink to="/fuel">Fuel</NavLink>
        {me.inventory && <NavLink to="/inventory">Inventory</NavLink>}
      </nav>
      <MissedBanner />
      {children}
    </div>
  );
}

function JobCard({ job, me }: { job: DriverJob; me: Me }) {
  const navigate = useNavigate();
  const open = () => navigate(`/job/${job.id}`);
  return (
    <div role="link" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === "Enter" && open()} className={`card job-card${job.crew.length > 1 ? " team" : ""}`} style={{ borderLeftColor: me.color }}>
      <TeamHaulBanner crew={job.crew} me={me.name} />
      <div className="row">
        <div className="job-name">{job.customerName}</div>
        {job.stage === "scheduled" ? <CallPill status={job.callStatus} /> : <StagePill stage={job.stage} />}
      </div>
      {(job.address || job.city) ? (
        <a className="map-link big" href={appleMapsUrl(job.address, job.city)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
          📍 {addressLine(job.address, job.city)}
        </a>
      ) : <div className="muted small">No address</div>}
      {(job.address || job.city || job.phone) && job.stage === "scheduled" && (
        <div className="card-actions" onClick={(e) => e.stopPropagation()}>
          {(job.address || job.city) && <a className="card-act map" href={appleMapsUrl(job.address, job.city)} target="_blank" rel="noreferrer">📍 Directions</a>}
          {job.phone.replace(/[^\d+]/g, "") && <a className="card-act call" href={`tel:${job.phone.replace(/[^\d+]/g, "")}`}>📞 {job.phone}</a>}
        </div>
      )}
      <div className="row" style={{ marginTop: 10 }}>
        <JobTypePill type={job.jobType} />
        <span className="muted small">{[job.building, job.scheduledTime].filter(Boolean).join(" · ")}</span>
      </div>
      {job.collectCents !== null && job.stage === "scheduled" && (
        <div className="collect-pill">💵 Collect {(job.collectCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}</div>
      )}
    </div>
  );
}

export function DriverHome({ me, tab = "today" }: { me: Me; tab?: Tab }) {
  return (
    <DriverShell me={me}>
      <CollectBanners />
      {tab === "log" ? <LogTab /> : <ScheduleTab me={me} week={tab === "week"} />}
    </DriverShell>
  );
}

function ScheduleTab({ me, week }: { me: Me; week: boolean }) {
  const today = useQuery({ queryKey: ["my-today"], queryFn: () => api.get<{ today: string }>("/my/schedule"), staleTime: 300_000 });
  const base = today.data?.today;
  // Week view: page through the weeks ahead (and back to this one).
  const [weekOffset, setWeekOffset] = useState(0);
  const from = base ? (week ? addDays(weekStart(base), weekOffset * 7) : base) : null;
  const to = from ? (week ? addDays(from, 6) : from) : null;
  const q = useQuery({
    queryKey: ["my-schedule", from, to],
    queryFn: () => api.get<{ jobs: DriverJob[]; notes: CalendarNote[] }>(`/my/schedule?from=${from}&to=${to}`),
    enabled: !!from,
    refetchInterval: 120_000,
  });

  // Days the office turned off for hauling (holidays), this view through two weeks out.
  const off = useQuery({
    queryKey: ["days-off-driver", from],
    queryFn: () => api.get<{ date: string; note: string }[]>(`/days-off?from=${from}&to=${addDays(from!, 14)}`),
    enabled: !!from,
    staleTime: 300_000,
  });
  const offOn = (d: string) => off.data?.find((x) => x.date === d);
  const offCard = (d: string) => { const o = offOn(d); return o ? <div className="card day-off-card">🚫 No hauling{o.note ? `: ${o.note}` : ""}</div> : null; };
  const upcomingOff = (off.data ?? []).filter((o) => o.date > (to ?? "") );
  const upcomingLine = upcomingOff.length ? (
    <div className="pad-x muted small" style={{ marginTop: 8 }}>
      Coming up: {upcomingOff.map((o) => `${fmtDay(o.date, { weekday: "short", month: "short", day: "numeric" })} off${o.note ? ` (${o.note})` : ""}`).join(" · ")}
    </div>
  ) : null;

  // Weather where this driver is working each day (middle of the day's stops).
  const dayArea = (d: string) => centroid((q.data?.jobs ?? []).filter((j) => j.scheduledDate === d && j.lat != null && j.lng != null).map((j) => ({ lat: j.lat!, lng: j.lng! })));
  const wxDays = from ? Array.from({ length: week ? 7 : 1 }, (_, i) => addDays(from, i)) : [];
  const wx = useWeather(wxDays.map(dayArea).filter((a): a is { lat: number; lng: number } => !!a));
  const wxFor = (d: string) => { const a = dayArea(d); return a ? <WeatherBadge data={wx.data} areas={[a]} date={d} /> : null; };

  if (!q.data) return <div className="pad muted">Loading…</div>;
  const jobs = q.data.jobs;
  const notes = q.data.notes ?? [];
  /** A day's stops with the office's notes in place, in the order the office set. */
  const dayItems = (d: string) =>
    [
      ...jobs.filter((j) => j.scheduledDate === d).map((j) => ({ order: j.dayOrder, job: j as DriverJob | null, note: null as CalendarNote | null })),
      ...notes.filter((n) => n.date === d).map((n) => ({ order: n.sortOrder, job: null as DriverJob | null, note: n as CalendarNote | null })),
    ].sort((a, b) => a.order - b.order);
  const renderItems = (d: string) =>
    dayItems(d).map((it) => (it.job ? <JobCard key={it.job.id} job={it.job} me={me} /> : <div key={it.note!.id} className="card driver-note">📝 {it.note!.text}</div>));
  const done = jobs.filter((j) => j.stage !== "scheduled").length;

  const addInv = <Link to="/add-job" className="btn add-inv-btn">+ Add job</Link>;
  if (!week) {
    return (
      <div>
        <div className="pad-x muted row" style={{ paddingTop: 12 }}>
          <span><b className="ink">{fmtDay(from!, { weekday: "long", month: "long", day: "numeric" })}</b> {wxFor(from!)} · {jobs.length} stop{jobs.length === 1 ? "" : "s"}</span>
          {addInv}
        </div>
        {offCard(from!)}
        {jobs.length === 0 && notes.length === 0 && !offOn(from!) && <div className="card empty-state">No jobs today.</div>}
        {renderItems(from!)}
        {jobs.length > 0 && (
          <div className="card pad" style={{ margin: "16px 14px" }}>
            <div className="row">
              <div><b>Done today</b><div className="muted small">{done} of {jobs.length} submitted</div></div>
              <div className="bar" style={{ width: 120 }}><i style={{ width: `${(done / jobs.length) * 100}%` }} /></div>
            </div>
          </div>
        )}
        {upcomingLine}
      </div>
    );
  }

  const days = Array.from({ length: 7 }, (_, i) => addDays(from!, i));
  return (
    <div>
      <div className="pad-x row" style={{ paddingTop: 12 }}>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn small" disabled={weekOffset <= 0} onClick={() => setWeekOffset(weekOffset - 1)}>‹ Prev</button>
          <b className="ink">{weekOffset === 0 ? "This week" : weekOffset === 1 ? "Next week" : `Week of ${fmtDay(from!, { month: "short", day: "numeric" })}`}</b>
          <button className="btn small" disabled={weekOffset >= 8} onClick={() => setWeekOffset(weekOffset + 1)}>Next ›</button>
        </div>
        {addInv}
      </div>
      {days.map((d) => {
        const dayJobs = jobs.filter((j) => j.scheduledDate === d);
        if (!dayJobs.length && !notes.some((n) => n.date === d) && !offOn(d)) return null;
        return (
          <section key={d}>
            <h3 className="day-head">{fmtDay(d, { weekday: "long", month: "short", day: "numeric" })}{d === base ? " · Today" : ""} {wxFor(d)}</h3>
            {offCard(d)}
            {renderItems(d)}
          </section>
        );
      })}
      {jobs.length === 0 && <div className="card empty-state">Nothing scheduled {weekOffset === 0 ? "this week" : "that week"} yet.</div>}
      {upcomingLine}
    </div>
  );
}

function LogTab() {
  const q = useQuery({ queryKey: ["my-log"], queryFn: () => api.get<{ today: string; jobs: DriverJob[] }>("/my/log") });
  if (!q.data) return <div className="pad muted">Loading…</div>;
  const { today, jobs } = q.data;
  const wk = weekStart(today);
  const month = today.slice(0, 7);
  const localDate = (ts: string) => new Date(ts).toLocaleDateString("en-CA");
  const groups: [string, DriverJob[]][] = [
    ["This week", jobs.filter((j) => localDate(j.submittedAt!) >= wk)],
    ["This month", jobs.filter((j) => localDate(j.submittedAt!) < wk && localDate(j.submittedAt!).startsWith(month))],
    ["Older", jobs.filter((j) => localDate(j.submittedAt!) < wk && !localDate(j.submittedAt!).startsWith(month))],
  ];
  return (
    <div>
      {jobs.length === 0 && <div className="card empty-state">Jobs you submit show up here for 60 days.</div>}
      {groups.map(([label, list]) =>
        list.length ? (
          <section key={label}>
            <h3 className="day-head">{label} <span className="muted">({list.length})</span></h3>
            {list.map((j) => (
              <Link key={j.id} to={`/job/${j.id}`} className="card job-card log-card">
                <div className="row">
                  <div className="job-name">{j.customerName}</div>
                  <StagePill stage={j.stage} />
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <JobTypePill type={j.jobType} />
                  <span className="muted small">{fmtDateTime(j.submittedAt!)} · {j.photos.length} photo{j.photos.length === 1 ? "" : "s"}</span>
                </div>
              </Link>
            ))}
          </section>
        ) : null,
      )}
      <p className="muted small pad">Jobs older than 60 days drop off this list.</p>
    </div>
  );
}

/** Urgent: jobs the driver didn't send in, rolled back to the pipeline. Stays until each is sent in or they say they didn't do it. */
function MissedBanner() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["my-missed"],
    queryFn: () => api.get<{ id: string; kind: "missed" | "sent_back"; customerName: string; missedDate: string; reason: string; lateUntil: string | null }[]>("/my/missed"),
    refetchInterval: 120_000,
  });
  const notMine = useMutation({
    mutationFn: (id: string) => api.post(`/my/missed/${id}/not-mine`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["my-missed"] }),
  });
  const all = q.data ?? [];
  if (!all.length) return null;
  const back = all.filter((m) => m.kind === "sent_back");
  const list = all.filter((m) => m.kind === "missed");
  const now = new Date().toISOString();
  const name = (n: string) => { const b = n.split("|")[0]!.trim(); const [last, first] = b.split(","); return first ? `${first.trim().split(" ")[0]} ${last!.trim()}`.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase()) : b; };
  const days = [...new Set(list.map((m) => m.missedDate))].map((d) => fmtDay(d, { weekday: "long", month: "short", day: "numeric" }));
  return (
    <div className="missed-urgent" role="alert">
      {back.length > 0 && (
        <>
          <div className="mu-head">↩ {back.length} REPORT{back.length === 1 ? "" : "S"} SENT BACK TO FIX</div>
          {back.map((m) => (
            <div key={m.id} className="mu-job">
              <div className="mu-name">{name(m.customerName)}{m.missedDate && <span> · {fmtDay(m.missedDate, { weekday: "short", month: "short", day: "numeric" })}</span>}</div>
              <div className="mu-reason">Office says: “{m.reason}”</div>
              <Link to={`/job/${m.id}`} className="mu-go">Fix it ›</Link>
            </div>
          ))}
        </>
      )}
      {list.length > 0 && <>
      <div className="mu-head" style={back.length ? { marginTop: 14 } : undefined}>🚨 {list.length} REPORT{list.length === 1 ? "" : "S"} NOT SENT IN</div>
      <div className="mu-sub">
        {list.length <= 3
          ? <>You didn't send in {list.map((m) => name(m.customerName)).join(" and ")} from {days.join(" and ")}.</>
          : <>You didn't send in {list.length} jobs.</>} Send {list.length === 1 ? "it" : "them"} now. You have 48 hours.
      </div>
      {list.map((m) => {
        const open = !!m.lateUntil && m.lateUntil > now;
        const left = m.lateUntil ? Math.max(0, Math.round((Date.parse(m.lateUntil) - Date.now()) / 3_600_000)) : 0;
        return (
          <div key={m.id} className="mu-job">
            <div className="mu-name">{name(m.customerName)} <span>· {fmtDay(m.missedDate, { weekday: "short", month: "short", day: "numeric" })}</span></div>
            {open
              ? <Link to={`/job/${m.id}`} className="mu-go">Send it in now ›<small>{left} hour{left === 1 ? "" : "s"} left</small></Link>
              : <a href="tel:2563993562" className="mu-go">48 hours are up: call the office ›</a>}
            <button className="mu-not" disabled={notMine.isPending}
              onClick={() => confirm(`You didn't do the ${name(m.customerName)} job? The office will be told.`) && notMine.mutate(m.id)}>
              I didn't do this job
            </button>
          </div>
        );
      })}
      </>}
    </div>
  );
}
