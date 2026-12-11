import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KEPT_PAID_TO_LABELS, type AccountingReport, type PayJob, type Payout } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText, JobTypePill } from "./bits";
import { fmtDateTime, fmtDay } from "../util";

const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const short = (d: string) => fmtDay(d, { month: "numeric", day: "numeric" });
const longDay = (d: string) => fmtDay(d, { weekday: "short", month: "short", day: "numeric" });

/**
 * Driver pay for the open pay week (Saturday–Friday). Everything owed is marked paid automatically every Friday at 11:59 PM,
 * so each week starts at $0. Any job's pay can be typed by hand. Past payouts are behind "Payment history".
 */
export function DriverPay({ report: r }: { report: AccountingReport }) {
  const qc = useQueryClient();
  const week = useQuery({ queryKey: ["pay-week"], queryFn: () => api.get<{ start: string; end: string }>("/accounting/pay-week"), staleTime: 60_000 });
  const unpaid = useQuery({ queryKey: ["accounting-unpaid"], queryFn: () => api.get<PayJob[]>("/accounting/unpaid") });
  const [openDriver, setOpenDriver] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const refresh = () => {
    for (const k of ["accounting", "accounting-unpaid", "payouts", "payout-jobs"]) qc.invalidateQueries({ queryKey: [k] });
  };
  const markPaid = useMutation({ mutationFn: (v: { jobIds: string[]; paid: boolean }) => api.post("/accounting/pay", v), onSuccess: refresh });

  const owed = unpaid.data ?? [];
  const drivers = r.drivers.filter((d) => owed.some((j) => j.driverId === d.id) || d.payHaulPct !== null || d.payRepoPct !== null);
  const wk = week.data;
  const noAmount = owed.filter((j) => j.payCents === null);
  const before = wk ? owed.filter((j) => j.date < wk.start && j.payCents !== null) : [];

  return (
    <section className="acct-sec">
      <div className="row-wrap" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <h2 style={{ marginBottom: 2 }}>Driver pay · this week</h2>
          <div className="muted small">
            {wk ? `${longDay(wk.start)} – ${longDay(wk.end)}. ` : ""}Everything owed is marked paid automatically Friday at 11:59 PM, then it starts over. Tap a pay amount to change it.
          </div>
        </div>
        <button className="btn small" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>🕘 Payment history {showHistory ? "▾" : "▸"}</button>
      </div>
      <ErrorText error={markPaid.error} />
      {noAmount.length > 0 && (
        <div className="warn-box small" style={{ margin: "10px 0" }}>
          {noAmount.length} job{noAmount.length === 1 ? " has" : "s have"} no pay amount (no pay rate set), so {noAmount.length === 1 ? "it stays" : "they stay"} owed until you type the amount or set the rate on the Team page.
        </div>
      )}
      {before.length > 0 && <div className="muted small" style={{ margin: "8px 0 0" }}>Includes {before.length} job{before.length === 1 ? "" : "s"} from earlier weeks.</div>}
      <div className="card table-wrap" style={{ marginTop: 10 }}>
        <table>
          <thead><tr><th>Driver</th><th>Rates</th><th className="num">Jobs</th><th className="num">Owed</th><th></th></tr></thead>
          <tbody>
            {drivers.map((d) => {
              const js = owed.filter((j) => j.driverId === d.id);
              const total = js.reduce((t, j) => t + (j.payCents ?? 0), 0);
              const payable = js.filter((j) => j.payCents !== null);
              const open = openDriver === d.id;
              return [
                <tr key={d.id} className="clickable" onClick={() => setOpenDriver(open ? null : d.id)}>
                  <td><i className="dot" style={{ background: d.color }} /> <b>{d.name}</b> <span className="muted small">{open ? "▾" : "▸"}</span></td>
                  <td className="small">{d.payHaulPct === null && d.payRepoPct === null ? <span className="danger-text">Not set</span> : `Hauls ${d.payHaulPct ?? "—"}% · Repos ${d.payRepoPct ?? "—"}%`}</td>
                  <td className="num">{js.length}</td>
                  <td className="num"><b>{usd(total)}</b>{js.some((j) => j.payCents === null) && <div className="danger-text small">some need an amount</div>}</td>
                  <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "right" }}>
                    {payable.length > 0 && (
                      <button className="btn small pri" disabled={markPaid.isPending}
                        onClick={() => confirm(`Mark ${payable.length} job${payable.length === 1 ? "" : "s"} paid to ${d.name} now (${usd(payable.reduce((t, j) => t + (j.payCents ?? 0), 0))})?`) && markPaid.mutate({ jobIds: payable.map((j) => j.id), paid: true })}>
                        Mark paid now
                      </button>
                    )}
                  </td>
                </tr>,
                open && (
                  <tr key={d.id + "-jobs"}>
                    <td colSpan={5} style={{ background: "var(--bg)" }}>
                      {js.length === 0 ? <div className="muted small">Nothing owed this week.</div> : <PayJobTable jobs={js} onChanged={refresh} />}
                    </td>
                  </tr>
                ),
              ];
            })}
            {drivers.length === 0 && <tr><td colSpan={5} className="muted">No drivers with pay rates yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {showHistory && <PaymentHistory onChanged={refresh} />}
    </section>
  );
}

function PayJobTable({ jobs, onChanged, paid }: { jobs: PayJob[]; onChanged: () => void; paid?: boolean }) {
  const unpay = useMutation({ mutationFn: (id: string) => api.post("/accounting/pay", { jobIds: [id], paid: false }), onSuccess: onChanged });
  return (
    <>
      <ErrorText error={unpay.error} />
      <table>
        <thead><tr><th>Date</th><th>Customer</th><th>Type</th><th className="num">Expensed</th><th className="num">Pay</th><th>How</th>{paid && <th></th>}</tr></thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id}>
              <td>{short(j.date)}</td>
              <td>{j.customerName}{j.keptPaidTo && <div className="muted small">Kept building · {KEPT_PAID_TO_LABELS[j.keptPaidTo]}</div>}</td>
              <td><JobTypePill type={j.jobType} /></td>
              <td className="num">{j.helperShare ? <span className="muted small">2nd driver</span> : <>{usd(j.expensedCents)}{j.fuelLineCents > 0 && <div className="muted small">incl. fuel {usd(j.fuelLineCents)}</div>}</>}</td>
              <td className="num"><PayAmount job={j} onChanged={onChanged} /></td>
              <td className="small muted">{j.payBasis}</td>
              {paid && (
                <td style={{ textAlign: "right" }}>
                  <button className="link-btn small" disabled={unpay.isPending}
                    onClick={() => confirm(`Take ${j.customerName} out of this payout? It goes back to owed this week.`) && unpay.mutate(j.id)}>Not paid</button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** A job's pay. Tap to type a different amount; clear it to go back to the rate. */
function PayAmount({ job, onChanged }: { job: PayJob; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState("");
  const save = useMutation({
    mutationFn: (amount: string) => api.post<PayJob>("/accounting/pay-amount", { jobId: job.id, amount: amount.trim() === "" ? null : amount }),
    onSuccess: () => { setEditing(false); onChanged(); },
  });
  if (!editing) {
    return (
      <button className="pay-amt" title="Change this amount" onClick={() => { setVal(job.payCents === null ? "" : (job.payCents / 100).toFixed(2)); setEditing(true); }}>
        <b>{job.payCents === null ? "Set amount" : usd(job.payCents)}</b> <span className="pay-pen">✏️</span>
        {job.payEdited && <div className="muted small">edited</div>}
      </button>
    );
  }
  const commit = () => {
    const cur = job.payCents === null ? "" : (job.payCents / 100).toFixed(2);
    if (val.trim() === cur) setEditing(false);
    else save.mutate(val);
  };
  return (
    <span className="pay-edit">
      <input autoFocus value={val} inputMode="decimal" placeholder={job.calcCents !== null ? `rate: ${(job.calcCents / 100).toFixed(2)}` : "0.00"}
        aria-label={`Pay for ${job.customerName}`} onChange={(e) => setVal(e.target.value.replace(/[^\d.]/g, ""))}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setEditing(false); }} onBlur={commit} disabled={save.isPending} />
      {job.payEdited && (
        <button className="link-btn small" onMouseDown={(e) => e.preventDefault()} onClick={() => save.mutate("")}>use rate{job.calcCents !== null ? ` (${usd(job.calcCents)})` : ""}</button>
      )}
      <ErrorText error={save.error} />
    </span>
  );
}

function PaymentHistory({ onChanged }: { onChanged: () => void }) {
  const q = useQuery({ queryKey: ["payouts"], queryFn: () => api.get<Payout[]>("/accounting/payouts") });
  const [open, setOpen] = useState<string | null>(null);
  if (!q.data) return <div className="muted pad">Loading payment history…</div>;
  return (
    <div className="card table-wrap pay-history" style={{ marginTop: 12 }}>
      <table>
        <thead><tr><th>Paid</th><th>Driver</th><th>How</th><th className="num">Jobs</th><th className="num">Total</th></tr></thead>
        <tbody>
          {q.data.length === 0 && <tr><td colSpan={5} className="muted">No payments yet.</td></tr>}
          {q.data.map((p) => [
            <tr key={p.id} className="clickable" onClick={() => setOpen(open === p.id ? null : p.id)}>
              <td>{p.kind === "weekly" ? `Week ending ${longDay(p.periodEnd)}` : fmtDateTime(p.paidAt)} <span className="muted small">{open === p.id ? "▾" : "▸"}</span></td>
              <td><i className="dot" style={{ background: p.driverColor }} /> {p.driverName}</td>
              <td className="small muted">{p.kind === "weekly" ? "Friday payout (automatic)" : `Marked paid${p.byName ? ` by ${p.byName}` : ""}`}</td>
              <td className="num">{p.jobCount}</td>
              <td className="num"><b>{usd(p.totalCents)}</b></td>
            </tr>,
            open === p.id && (
              <tr key={p.id + "-jobs"}><td colSpan={5} style={{ background: "var(--bg)" }}><PayoutJobs id={p.id} onChanged={onChanged} /></td></tr>
            ),
          ])}
        </tbody>
      </table>
    </div>
  );
}

function PayoutJobs({ id, onChanged }: { id: string; onChanged: () => void }) {
  const q = useQuery({ queryKey: ["payout-jobs", id], queryFn: () => api.get<PayJob[]>(`/accounting/payouts/${id}/jobs`) });
  if (!q.data) return <div className="muted small">Loading…</div>;
  return <PayJobTable jobs={q.data} onChanged={onChanged} paid />;
}
