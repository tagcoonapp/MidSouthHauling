import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import type { OfficeJob } from "../../../shared/domain";
import { api } from "../api";
import { JobTypePill } from "../components/bits";
import { useMe } from "../App";
import { JobDrawer } from "./JobDrawer";
import { matchesSearch, useTeam } from "./Board";
import { fmtDay } from "../util";
import { expenseInstructions } from "../../../shared/expense-instructions";

const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Approved jobs and their expenses. Owners and the scheduler. */
export function Completed() {
  const me = useMe().data!;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["completed"], queryFn: () => api.get<OfficeJob[]>("/completed") });
  const drivers = (useTeam().data ?? []).filter((u) => u.role === "driver");
  const [open, setOpen] = useState<string | null>(null);
  const [month, setMonth] = useState<string>("");
  const [copied, setCopied] = useState(false);
  const [search, setSearch] = useState("");
  const entered = useMutation({
    mutationFn: (v: { id: string; entered: boolean }) => api.post(`/jobs/${v.id}/entered`, { entered: v.entered }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["completed"] }),
  });
  if (!q.data) return <div className="muted">Loading…</div>;

  const monthOf = (j: OfficeJob) => (j.expenses?.[0]?.approvedAt ?? j.createdAt).slice(0, 7);
  const months = [...new Set(q.data.map(monthOf))].sort().reverse();
  const inMonth = month ? q.data.filter((j) => monthOf(j) === month) : q.data;
  // Search: name, lot, phone (any digits, e.g. the last 4), address, city, serial, building, and driver.
  const jobs = search.trim()
    ? inMonth.filter((j) => matchesSearch(j, search) || (j.driverName ?? "").toLowerCase().includes(search.trim().toLowerCase()))
    : inMonth;
  const sum = (j: OfficeJob) => (j.expenses ?? []).reduce((t, e) => t + e.amountCents, 0);
  const total = jobs.reduce((t, j) => t + sum(j), 0);
  const fuel = jobs.reduce((t, j) => t + (j.expenses ?? []).filter((e) => e.kind === "fuel").reduce((s, e) => s + e.amountCents, 0), 0);
  const notEntered = jobs.filter((j) => j.expenses?.length && !j.expenses[0]!.enteredAt).length;
  const canMark = me.permissions.approveExpenses;

  return (
    <div>
      <div className="top">
        <div><h1>Completed</h1><div className="muted">Approved jobs and their expenses, newest first.</div></div>
        <div className="row-wrap" style={{ gap: 8 }}>
        {canMark && (
          <button className="btn small pri" title="Copies step-by-step instructions to paste into Claude in Chrome"
            onClick={async () => { await navigator.clipboard?.writeText(expenseInstructions(location.origin)).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 2500); }}>
            {copied ? "✓ Copied: paste into Claude in Chrome" : "Copy NetSuite instructions for Claude in Chrome"}
          </button>
        )}
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, phone (last 4), serial, driver…" aria-label="Search completed jobs" style={{ width: 280 }} />
        <select value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 180 }}>
          <option value="">All months</option>
          {months.map((m) => <option key={m} value={m}>{new Date(m + "-15").toLocaleDateString("en-US", { month: "long", year: "numeric" })}</option>)}
        </select>
        </div>
      </div>
      <div className="kpis">
        <div className="card kpi"><div className="l">Expensed</div><div className="v">{usd(total)}</div></div>
        <div className="card kpi"><div className="l">Jobs</div><div className="v">{jobs.length}</div></div>
        <div className="card kpi"><div className="l">Repo fuel charges</div><div className="v">{usd(fuel)}</div></div>
        {canMark && <div className="card kpi"><div className="l">Not yet in NetSuite</div><div className="v">{notEntered}</div></div>}
      </div>
      {jobs.length === 0 ? (
        <div className="card empty-state">{search.trim() ? "No completed jobs match that search." : "No approved jobs yet."}</div>
      ) : (
        <div className="card table-wrap cards-on-phone">
          <table>
            <thead><tr><th>Job date</th><th>Customer</th><th>Type</th><th>Serial #</th><th>Driver</th><th>Collected</th><th>Expense</th><th>Photos</th>{canMark && <th>In NetSuite</th>}</tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id} className="clickable" onClick={() => setOpen(j.id)}>
                  <td data-label="Job date">{j.scheduledDate ? fmtDay(j.scheduledDate, { month: "numeric", day: "numeric" }) : "—"}</td>
                  <td data-label="Customer"><b>{j.customerName}</b></td>
                  <td data-label="Type"><JobTypePill type={j.jobType} /></td>
                  <td data-label="Serial #">{j.serial}</td>
                  <td data-label="Driver"><i className="dot" style={{ background: j.driverColor ?? "#999" }} /> {j.driverName}</td>
                  <td data-label="Collected">{j.collectedCents ? <>{usd(j.collectedCents)}<div className="muted small">{j.collectedMethod ?? ""}</div></> : <span className="muted">—</span>}</td>
                  <td data-label="Expense">
                    {j.jobType === "private_move" ? <span className="muted">Not expensed</span> : <b>{usd(sum(j))}</b>}
                    {(j.expenses?.length ?? 0) > 1 && <div className="muted small">{j.expenses!.map((e) => (e.kind === "fuel" ? `fuel ${usd(e.amountCents)}` : usd(e.amountCents))).join(" + ")}</div>}
                  </td>
                  <td data-label="Photos" onClick={(e) => e.stopPropagation()}>{j.photos.length ? <Link to={`/photos/${j.id}`}>🖼 Photos ({j.photos.length})</Link> : <span className="muted">—</span>}</td>
                  {canMark && (
                    <td data-label="In NetSuite" onClick={(e) => e.stopPropagation()}>
                      <label className="checkbox small">
                        <input type="checkbox" aria-label={`In NetSuite: ${j.customerName}`} checked={!!j.expenses?.[0]?.enteredAt} onChange={(e) => entered.mutate({ id: j.id, entered: e.target.checked })} />
                        {j.expenses?.[0]?.enteredAt ? "Entered" : "Not yet"}
                      </label>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <JobDrawer id={open} me={me} drivers={drivers} onClose={() => setOpen(null)} />}
    </div>
  );
}
