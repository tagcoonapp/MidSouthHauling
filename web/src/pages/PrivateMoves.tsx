import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MoveInquiry } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "../components/bits";
import { fmtDateTime, fmtDay } from "../util";

const STATUS_LABEL: Record<MoveInquiry["status"], string> = { new: "New", quoted: "Quoted", booked: "Booked", declined: "Declined" };
const usd = (c: number) => (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const mapsDir = (a: string, b: string) => `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a)}&destination=${encodeURIComponent(b)}`;
const maps = (a: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}`;

export function useInquiries(enabled = true) {
  return useQuery({ queryKey: ["inquiries"], queryFn: () => api.get<MoveInquiry[]>("/inquiries"), enabled, refetchInterval: 120_000 });
}

/** Quote requests from midsouthsheds.com. Quote them, then book them into the pipeline as Private Moves. */
export function PrivateMoves() {
  const q = useInquiries();
  const test = useMutation({ mutationFn: () => api.post<{ ok: boolean; to: string }>("/inquiries/test-alert") });
  const [filter, setFilter] = useState<"open" | MoveInquiry["status"] | "all">("open");
  const [openId, setOpenId] = useState<string | null>(null);
  const list = (q.data ?? []).filter((i) => filter === "all" || (filter === "open" ? i.status === "new" || i.status === "quoted" : i.status === filter));
  const count = (s: MoveInquiry["status"]) => (q.data ?? []).filter((i) => i.status === s).length;

  return (
    <div>
      <div className="top">
        <div><h1>Private moves</h1><div className="muted">Quote requests from midsouthsheds.com. Call them, set a quote, then book it into the pipeline.</div></div>
        <div style={{ textAlign: "right" }}>
          <button className="btn small" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? "Sending…" : "📱 Send test text"}</button>
          {test.isSuccess && <div className="ok-text small">Sent to {test.data.to}. Check your phone.</div>}
          <ErrorText error={test.error} />
        </div>
      </div>
      <div className="row-wrap" style={{ gap: 6, marginBottom: 12 }}>
        {([["open", `Open (${count("new") + count("quoted")})`], ["new", `New (${count("new")})`], ["quoted", `Quoted (${count("quoted")})`], ["booked", `Booked (${count("booked")})`], ["declined", `Declined (${count("declined")})`], ["all", "All"]] as const).map(([k, l]) => (
          <button key={k} className={`driver-filter${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      {q.isLoading && <div className="muted">Loading…</div>}
      {!q.isLoading && list.length === 0 && <div className="card empty-state">No requests here yet. They show up when someone fills out the form on midsouthsheds.com.</div>}
      <div className="inq-list">
        {list.map((i) => (
          <div key={i.id} className={`card inq-card${i.status === "new" ? " new" : ""}`}>
            <button className="inq-head" onClick={() => setOpenId(openId === i.id ? null : i.id)}>
              {i.photos[0] ? <img src={i.photos[0]} alt="" /> : <span className="inq-noimg">📷</span>}
              <span className="inq-main">
                <span className="row"><b>{i.name}</b><span className={`pill inq-${i.status}`}>{STATUS_LABEL[i.status]}{i.quoteCents !== null ? ` · ${usd(i.quoteCents)}` : ""}</span></span>
                <span className="small muted">{[i.width && i.length ? `${i.width}x${i.length}` : "", i.style].filter(Boolean).join(" ") || "Size not given"} · {i.photos.length} photo{i.photos.length === 1 ? "" : "s"} · {fmtDateTime(i.createdAt)}</span>
                <span className="small">{i.pickupAddress} → {i.dropoffAddress}</span>
              </span>
            </button>
            {openId === i.id && <InquiryDetail inq={i} />}
          </div>
        ))}
      </div>
    </div>
  );
}

function InquiryDetail({ inq }: { inq: MoveInquiry }) {
  const qc = useQueryClient();
  const [quote, setQuote] = useState(inq.quoteCents === null ? "" : (inq.quoteCents / 100).toFixed(2));
  const [notes, setNotes] = useState(inq.officeNotes);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["inquiries"] }); qc.invalidateQueries({ queryKey: ["board"] }); };
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => api.patch(`/inquiries/${inq.id}`, b), onSuccess: refresh });
  const book = useMutation({ mutationFn: () => api.post(`/inquiries/${inq.id}/to-job`), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api.del(`/inquiries/${inq.id}`), onSuccess: refresh });
  const tel = inq.phone.replace(/[^\d+]/g, "");
  return (
    <div className="inq-detail">
      <div className="inq-grid">
        <div>
          <div className="row-wrap" style={{ gap: 8, marginBottom: 10 }}>
            <a className="card-act call" href={`tel:${tel}`}>📞 {inq.phone}</a>
            {inq.email && <a className="btn small" href={`mailto:${inq.email}`}>✉️ {inq.email}</a>}
            <a className="btn small" href={mapsDir(inq.pickupAddress, inq.dropoffAddress)} target="_blank" rel="noreferrer">🗺 Route & miles</a>
          </div>
          <dl className="inq-dl">
            <dt>Pick up</dt><dd><a href={maps(inq.pickupAddress)} target="_blank" rel="noreferrer">{inq.pickupAddress}</a></dd>
            <dt>Deliver to</dt><dd><a href={maps(inq.dropoffAddress)} target="_blank" rel="noreferrer">{inq.dropoffAddress}</a></dd>
            <dt>Building</dt><dd>{[inq.width && inq.length ? `${inq.width} x ${inq.length} ft` : inq.width ? `${inq.width} ft wide` : "", inq.style].filter(Boolean).join(" · ") || "—"}</dd>
            <dt>Sitting on</dt><dd>{inq.sittingOn || "—"}</dd>
            <dt>In the way</dt><dd>{inq.accessNotes || "—"}</dd>
            <dt>Wants it</dt><dd>{inq.preferredDate ? fmtDay(inq.preferredDate, { weekday: "short", month: "short", day: "numeric" }) : "—"}</dd>
            <dt>Notes</dt><dd>{inq.notes || "—"}</dd>
            {inq.heardFrom && <><dt>Heard from</dt><dd>{inq.heardFrom}</dd></>}
          </dl>
        </div>
        <div className="inq-photos">
          {inq.photos.map((p, n) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt={`Photo ${n + 1}`} /></a>)}
        </div>
      </div>
      <div className="form grid2 inq-quote">
        <label>Quote ($)<input value={quote} inputMode="decimal" placeholder="e.g. 450" onChange={(e) => setQuote(e.target.value)} onBlur={() => quote !== (inq.quoteCents === null ? "" : (inq.quoteCents / 100).toFixed(2)) && patch.mutate({ quote })} /></label>
        <label>Office notes<input value={notes} placeholder="Called 12/3, wants Saturday…" onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== inq.officeNotes && patch.mutate({ officeNotes: notes })} /></label>
      </div>
      <ErrorText error={patch.error || book.error || del.error} />
      <div className="row-wrap" style={{ gap: 8 }}>
        {inq.status !== "booked" && (
          <>
            <button className="btn small" disabled={patch.isPending} onClick={() => patch.mutate({ status: "quoted", quote })}>Mark quoted</button>
            <button className="btn pri small" disabled={book.isPending} onClick={() => book.mutate()}>✅ Booked: put in the pipeline</button>
            {inq.status !== "declined" && <button className="btn small" onClick={() => patch.mutate({ status: "declined" })}>Declined</button>}
          </>
        )}
        {inq.status === "booked" && <span className="ok-text small">✓ In the pipeline as a Private Move. Schedule it from the Schedule page.</span>}
        <span style={{ flex: 1 }} />
        <button className="link-btn small danger-text" onClick={() => confirm(`Delete ${inq.name}'s request and photos?`) && del.mutate()}>Delete</button>
      </div>
    </div>
  );
}
