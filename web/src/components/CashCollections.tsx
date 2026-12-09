import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CashCollection, CollectBanner, Me } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "./bits";
import { fmtDateTime, fmtDay } from "../util";

const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (d: string | null) => (d ? fmtDay(d, { weekday: "short", month: "numeric", day: "numeric" }) : "");

/** Driver: a banner for each balance to collect, until they tick "collected in cash" (or say check/card). */
export function CollectBanners() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["my-collections"], queryFn: () => api.get<CollectBanner[]>("/my/collections"), refetchInterval: 120_000 });
  const ack = useMutation({
    mutationFn: (v: { jobId: string; how: "cash" | "noncash" }) => api.post(`/jobs/${v.jobId}/collected`, { how: v.how }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my-collections"] }); qc.invalidateQueries({ queryKey: ["my-schedule"] }); qc.invalidateQueries({ queryKey: ["job"] }); },
  });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <div className="collect-banners">
      <ErrorText error={ack.error} />
      {list.map((b) => (
        <div key={b.jobId} className="collect-banner" role="alert">
          <div className="collect-top">💵 <b>Collect {usd(b.collectCents)}</b> from <b>{b.customerName}</b>{b.date && <span className="muted small"> · {day(b.date)}</span>}</div>
          <label className="collect-check">
            <input type="checkbox" disabled={ack.isPending}
              onChange={(e) => {
                if (!e.target.checked) return;
                if (confirm(`You collected ${usd(b.collectCents)} in cash from ${b.customerName}?`)) ack.mutate({ jobId: b.jobId, how: "cash" });
                else e.target.checked = false;
              }} />
            I collected the {usd(b.collectCents)} in cash
          </label>
          <button className="link-btn small" disabled={ack.isPending}
            onClick={() => confirm(`${b.customerName} paid by check or card?`) && ack.mutate({ jobId: b.jobId, how: "noncash" })}>
            Paid by check or card instead
          </button>
        </div>
      ))}
    </div>
  );
}

/** Office dashboard: cash the drivers collected, for the scheduler / Jeff to confirm. */
export function CashToConfirm({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["cash-pending"], queryFn: () => api.get<CashCollection[]>("/cash/pending"), enabled: me.permissions.viewFinancial, refetchInterval: 60_000 });
  const confirmCash = useMutation({
    mutationFn: (jobId: string) => api.post(`/jobs/${jobId}/cash-confirm`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cash-pending"] }); qc.invalidateQueries({ queryKey: ["cash-all"] }); },
  });
  const list = q.data ?? [];
  if (!list.length) return null;
  const total = list.reduce((t, c) => t + (c.collectedCents ?? c.balanceCents), 0);
  return (
    <div className="inq-banner cash-banner">
      <div className="row"><b>💵 {list.length} cash collection{list.length === 1 ? "" : "s"} to confirm ({usd(total)})</b>{!me.confirmsCollections && <span className="muted small">Waiting on the people set to confirm cash</span>}</div>
      <ErrorText error={confirmCash.error} />
      <div className="inq-banner-list">
        {list.map((c) => (
          <div key={c.jobId} className="inq-chip cash-chip">
            <span>
              <b>{usd(c.collectedCents ?? c.balanceCents)} · {c.customerName}</b>
              <span className="muted small"><i className="dot" style={{ background: c.driverColor ?? "#999" }} /> {c.driverName} · {fmtDateTime(c.ackAt)}{c.collectedCents !== null && c.collectedCents !== c.balanceCents ? ` · balance was ${usd(c.balanceCents)}` : ""}</span>
            </span>
            {me.confirmsCollections && (
              <button className="btn small pri" disabled={confirmCash.isPending} onClick={() => confirmCash.mutate(c.jobId)}>✓ Confirm</button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Accounting: the record of every cash collection, folded away until opened. */
export function CashRecord({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["cash-all"], queryFn: () => api.get<CashCollection[]>("/cash/all"), enabled: open });
  const toggle = useMutation({
    mutationFn: (v: { jobId: string; undo: boolean }) => api.post(`/jobs/${v.jobId}/cash-confirm`, { undo: v.undo }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cash-all"] }); qc.invalidateQueries({ queryKey: ["cash-pending"] }); },
  });
  return (
    <section className="acct-sec">
      <div className="row-wrap" style={{ justifyContent: "space-between" }}>
        <div><h2 style={{ marginBottom: 2 }}>Cash collections</h2><div className="muted small">Cash drivers collected on balances, and who confirmed it came in. Checks and cards aren't recorded here.</div></div>
        <button className="btn small" aria-expanded={open} onClick={() => setOpen((v) => !v)}>💵 Show record {open ? "▾" : "▸"}</button>
      </div>
      {open && (
        <div className="card table-wrap cards-on-phone" style={{ marginTop: 10 }}>
          <ErrorText error={toggle.error} />
          {!q.data ? <div className="muted pad">Loading…</div> : (
            <table>
              <thead><tr><th>Job date</th><th>Customer</th><th>Driver</th><th className="num">Collected</th><th>Driver checked</th><th>Confirmed</th></tr></thead>
              <tbody>
                {q.data.length === 0 && <tr><td colSpan={6} className="muted">No cash collections yet.</td></tr>}
                {q.data.map((c) => (
                  <tr key={c.jobId}>
                    <td data-label="Job date">{day(c.date)}</td>
                    <td data-label="Customer"><b>{c.customerName}</b></td>
                    <td data-label="Driver"><i className="dot" style={{ background: c.driverColor ?? "#999" }} /> {c.driverName}</td>
                    <td data-label="Collected" className="num"><b>{usd(c.collectedCents ?? c.balanceCents)}</b>{c.collectedCents !== null && c.collectedCents !== c.balanceCents && <div className="muted small">balance {usd(c.balanceCents)}</div>}</td>
                    <td data-label="Driver checked">{fmtDateTime(c.ackAt)}</td>
                    <td data-label="Confirmed">
                      {c.confirmedAt ? <>✓ {c.confirmedByName} <span className="muted small">{fmtDateTime(c.confirmedAt)}</span></> : <span className="danger-text">Not yet</span>}
                      {me.confirmsCollections && (
                        <div>
                          <button className="link-btn small" disabled={toggle.isPending} onClick={() => toggle.mutate({ jobId: c.jobId, undo: !!c.confirmedAt })}>{c.confirmedAt ? "Undo" : "Confirm"}</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
