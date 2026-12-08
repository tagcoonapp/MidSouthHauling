import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MOODY_SHOP_LOT, baseCustomerName, daysOnUs, lotFromName, type OfficeJob } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "../components/bits";
import { useMe } from "../App";
import { JobDrawer } from "./JobDrawer";
import { matchesSearch, useTeam } from "./Board";
import { fmtDateTime } from "../util";

type ShopData = { waiting: OfficeJob[]; recent: OfficeJob[] };

export const useShopBuilds = (enabled: boolean) =>
  useQuery({ queryKey: ["shop-builds"], queryFn: () => api.get<ShopData>("/jobs/shop-builds"), enabled, refetchInterval: 120_000 });

/**
 * Shop builds from Toccoa, South Fulton and Mize wait here, off the pipeline.
 * When one gets to Moody, someone marks it: it's renamed "… | Moody Shop Build" and goes on the pipeline.
 */
export function ShopBuilds() {
  const me = useMe().data!;
  const qc = useQueryClient();
  const q = useShopBuilds(true);
  const drivers = (useTeam().data ?? []).filter((u) => u.role === "driver");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["shop-builds"] }); qc.invalidateQueries({ queryKey: ["board"] }); };
  const atMoody = useMutation({ mutationFn: (id: string) => api.post(`/jobs/${id}/at-moody`), onSuccess: refresh });
  const undo = useMutation({ mutationFn: (id: string) => api.post(`/jobs/${id}/undo-moody`), onSuccess: refresh });

  if (!q.data) return <div className="muted">Loading…</div>;
  const waiting = search.trim() ? q.data.waiting.filter((j) => matchesSearch(j, search)) : q.data.waiting;

  return (
    <div>
      <div className="top">
        <div><h1>Shop builds</h1><div className="muted">Builds from Toccoa, South Fulton and Mize wait here, off the pipeline. Once one is at Moody, mark it and it goes on the pipeline as "{MOODY_SHOP_LOT}".</div></div>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, serial, phone…" aria-label="Search shop builds" style={{ width: 260 }} />
      </div>
      <ErrorText error={atMoody.error ?? undo.error} />

      <h3>Waiting at the shop <span className="muted">({q.data.waiting.length})</span></h3>
      {waiting.length === 0 ? (
        <div className="card empty-state">{search.trim() ? "None match that search." : "Nothing waiting. New shop builds show up here when they're imported."}</div>
      ) : (
        <div className="card table-wrap cards-on-phone">
          <table>
            <thead><tr><th>Customer</th><th>Shop</th><th>Serial #</th><th>City</th><th>Waiting</th><th /></tr></thead>
            <tbody>
              {waiting.map((j) => {
                const d = daysOnUs(j.createdAt);
                return (
                  <tr key={j.id} className="clickable" onClick={() => setOpen(j.id)}>
                    <td data-label="Customer"><b>{baseCustomerName(j.customerName)}</b>{j.building && <div className="muted small">{j.building}</div>}</td>
                    <td data-label="Shop">{lotFromName(j.customerName) || "—"}</td>
                    <td data-label="Serial #">{j.serial || <span className="muted">—</span>}</td>
                    <td data-label="City">{j.city || <span className="muted">—</span>}</td>
                    <td data-label="Waiting"><span className={`days${d >= 14 ? " old" : d >= 7 ? " aging" : ""}`}>{d === 0 ? "Today" : `${d} day${d === 1 ? "" : "s"}`}</span></td>
                    <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "right" }}>
                      <button className="btn pri at-moody-btn" disabled={atMoody.isPending && atMoody.variables === j.id} onClick={() => atMoody.mutate(j.id)}>✓ At Moody</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {q.data.recent.length > 0 && (
        <>
          <h3 style={{ marginTop: 28 }}>Marked at Moody <span className="muted">(last 14 days)</span></h3>
          <div className="card table-wrap cards-on-phone">
            <table>
              <thead><tr><th>Job</th><th>Serial #</th><th>Marked</th><th>Now</th><th /></tr></thead>
              <tbody>
                {q.data.recent.map((j) => (
                  <tr key={j.id} className="clickable" onClick={() => setOpen(j.id)}>
                    <td data-label="Job"><b>{j.customerName}</b></td>
                    <td data-label="Serial #">{j.serial || <span className="muted">—</span>}</td>
                    <td data-label="Marked">{j.atMoodyAt ? fmtDateTime(j.atMoodyAt) : ""}{j.atMoodyByName && <div className="muted small">by {j.atMoodyByName}</div>}</td>
                    <td data-label="Now">{j.stage === "pipeline" ? "On the pipeline" : j.stage === "scheduled" ? `Scheduled${j.driverName ? ` · ${j.driverName}` : ""}` : j.stage === "submitted" ? "Done, pending" : "Done"}</td>
                    <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "right" }}>
                      {j.stage === "pipeline" && <button className="link-btn small" onClick={() => confirm(`Put ${baseCustomerName(j.customerName)} back on Shop builds (not at Moody yet)?`) && undo.mutate(j.id)}>Undo</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {open && <JobDrawer id={open} me={me} drivers={drivers} onClose={() => { setOpen(null); refresh(); }} />}
    </div>
  );
}
