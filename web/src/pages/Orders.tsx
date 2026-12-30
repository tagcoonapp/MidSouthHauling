import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EMPLOYMENT_CHOICES, ORDER_AGREEMENTS, ORDER_FORM_LABELS, PAY_PLANS, type Address, type OrderAnswers, type OrderForm, type PayPlan, type Person, type RtoField } from "../../../shared/orders";
import { api } from "../api";
import { ErrorText, Lightbox, Modal } from "../components/bits";
import { fmtDateTime } from "../util";

interface OrderSummary {
  id: string; itemId: string | null; form: OrderForm; status: "new" | "processed" | "canceled"; name: string; email: string; phone: string; address: string;
  building: string; serial: string; lot: string; priceCents: number | null; downCents: number | null; monthlyCents: number | null;
  payPlan: string; createdAt: string; processedAt: string | null; cardDeletedAt: string | null; rtoEnteredAt: string | null;
}
interface OrderDetail extends OrderSummary { answers: OrderAnswers; files: { id: string; kind: string; url: string }[]; rto: RtoField[]; sheetCents: number | null }

/** The values to type into RTO Streamline, in page order, each with a copy button. */
function RtoSheet({ fields }: { fields: RtoField[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  let lastBar = "";
  return (
    <div className="rto-sheet">
      {fields.map((f) => {
        const head = f.bar !== lastBar ? (lastBar = f.bar) : null;
        return (
          <div key={f.bar + f.label}>
            {head && <div className="small" style={{ fontWeight: 800, marginTop: 8 }}>{head}</div>}
            <div className="copyrow">
              <div className="k">{f.label}</div>
              <div className="v">{f.value || <span className="muted">—</span>}{f.note && <div className="muted small">{f.note}</div>}</div>
              {f.value && <div className="c-wrap"><button className="btn small" onClick={async () => { await navigator.clipboard?.writeText(f.value); setCopied(f.label); setTimeout(() => setCopied(null), 1200); }}>{copied === f.label ? "✓" : "Copy"}</button></div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const usd = (c: number | null) => (c === null ? "—" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }));
const person = (p?: Person) => (p ? `${p.first} ${p.last}`.trim() : "");
const addr = (a?: Address) => (a ? [a.street, a.street2, a.city, `${a.state} ${a.zip}`].map((x) => x?.trim()).filter(Boolean).join(", ") : "");
const FILE_LABEL: Record<string, string> = { license: "Driver's license", second_id: "Second ID", card: "Card", signature: "Signature" };

export function useNewOrders(enabled: boolean) {
  return useQuery({ queryKey: ["orders-count"], queryFn: () => api.get<{ new: number }>("/orders/count"), enabled, refetchInterval: 120_000 });
}

/** Orders customers sent from a building's order link. Scheduler and owners only. */
export function OrdersPage() {
  const q = useQuery({ queryKey: ["orders"], queryFn: () => api.get<OrderSummary[]>("/orders"), refetchInterval: 60_000 });
  const [open, setOpen] = useState<string | null>(null);
  const list = q.data ?? [];
  return (
    <div>
      <div className="top"><div><h1>Orders</h1><div className="muted">Sent from each building's order links (Inventory → a building → Order forms). Only you, Jeff and Jason can see these.</div></div></div>
      <ErrorText error={q.error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Sent</th><th>Customer</th><th>Form</th><th>Building</th><th className="num">Price</th><th>Status</th></tr></thead>
          <tbody>
            {list.map((o) => (
              <tr key={o.id} className="clickable" onClick={() => setOpen(o.id)} style={{ opacity: o.status === "canceled" ? 0.5 : 1 }}>
                <td className="small">{fmtDateTime(o.createdAt)}</td>
                <td><b>{o.name}</b><div className="muted small">{o.phone}</div></td>
                <td className="small">{ORDER_FORM_LABELS[o.form]}{o.payPlan ? <div className="muted">{PAY_PLANS[o.payPlan as PayPlan] ?? ""}</div> : null}</td>
                <td className="small">{o.building}{o.serial ? <div className="muted">{o.serial}</div> : null}{o.lot ? <div className="muted">{o.lot}</div> : null}</td>
                <td className="num">{usd(o.priceCents)}</td>
                <td className="small">
                  {o.status === "new" ? <span className="badge">New</span> : o.status === "processed" ? "Done" : "Canceled"}
                  {o.form !== "cash" && <div className="muted">{o.rtoEnteredAt ? "✓ In RTO Streamline" : "Not in RTO Streamline yet"}</div>}
                </td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={6} className="muted">{q.isLoading ? "Loading…" : "No orders yet."}</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <OrderModal id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function OrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["order", id], queryFn: () => api.get<OrderDetail>(`/orders/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["order", id] }); qc.invalidateQueries({ queryKey: ["orders"] }); qc.invalidateQueries({ queryKey: ["orders-count"] }); };
  const status = useMutation({ mutationFn: (b: { status?: string; rtoEntered?: boolean }) => api.post(`/orders/${id}/status`, b), onSuccess: refresh });
  const delCard = useMutation({ mutationFn: () => api.post(`/orders/${id}/delete-card`), onSuccess: refresh });
  const [view, setView] = useState<number | null>(null);
  const o = q.data;
  const a = o?.answers;
  const pics = (o?.files ?? []).filter((f) => f.kind !== "signature");
  const row = (k: string, v: React.ReactNode) => (v ? <div className="copyrow"><div className="k">{k}</div><div className="v">{v}</div></div> : null);
  return (
    <Modal title={o ? `${o.name} · ${ORDER_FORM_LABELS[o.form]}` : "Order"} onClose={onClose}>
      {!o || !a ? <div className="muted">Loading…</div> : (
        <div className="form">
          <div className="small muted">Sent {fmtDateTime(o.createdAt)}</div>
          <h3 className="sec-head">Building</h3>
          {row("Building", `${o.building}${o.serial ? ` · ${o.serial}` : ""}${o.lot ? ` · ${o.lot}` : ""}`)}
          {row("Cash price", usd(o.priceCents))}
          {row("Down / monthly", `${usd(o.downCents)} down · ${usd(o.monthlyCents)}/mo + tax`)}
          {o.form === "cash" && row("Paying", PAY_PLANS[o.payPlan as PayPlan] ?? o.payPlan)}
          <h3 className="sec-head">Customer</h3>
          {row("Name", person(a.name))}
          {row("Email", a.email)}
          {row("Phone", a.phone)}
          {row("Delivery address", addr(a.address))}
          {o.form !== "cash" && <>
            {row("SSN", a.ssn)}
            {row("Reference 1", `${person(a.ref1)} · ${a.ref1Phone ?? ""}`)}
            {row("Reference 2", `${person(a.ref2)} · ${a.ref2Phone ?? ""}`)}
            {row("Employer", [a.employerName, addr(a.employerAddress), a.employerPhone].filter(Boolean).join(" · "))}
            {a.employment && EMPLOYMENT_CHOICES.includes(a.employment as (typeof EMPLOYMENT_CHOICES)[number]) && row("Employment", a.employment)}
          </>}
          {o.form === "rto_card" && row("Card security code", o.cardDeletedAt ? <span className="muted">Deleted {fmtDateTime(o.cardDeletedAt)}</span> : a.cardCode || "—")}
          {row("Blocks", a.blocks)}
          {row("Agreed to", `${a.agreed.length} of ${Object.keys(ORDER_AGREEMENTS).length} statements`)}
          <h3 className="sec-head">Pictures</h3>
          <div className="row-wrap" style={{ gap: 10 }}>
            {pics.map((f, i) => (
              <div key={f.id} style={{ textAlign: "center" }}>
                <img src={f.url} alt={FILE_LABEL[f.kind]} style={{ width: 140, height: 100, objectFit: "cover", borderRadius: 8, cursor: "zoom-in" }} onClick={() => setView(i)} />
                <div className="small">{FILE_LABEL[f.kind] ?? f.kind} · <a href={`${f.url}?download=${encodeURIComponent(`${o.name}-${f.kind}`)}`}>Download</a></div>
              </div>
            ))}
            {!pics.length && <span className="muted small">None.</span>}
          </div>
          {(o.files ?? []).filter((f) => f.kind === "signature").map((f) => (
            <div key={f.id}><div className="small muted">Signature</div><img src={f.url} alt="Signature" style={{ maxWidth: 320, background: "#fff", borderRadius: 6 }} /></div>
          ))}
          {view !== null && <Lightbox urls={pics.map((f) => f.url)} start={view} onClose={() => setView(null)} />}
          {o.form !== "cash" && (
            <details className="mt">
              <summary><b>RTO Streamline: what to enter</b></summary>
              <div className="muted small" style={{ margin: "6px 0" }}>In page order. You enter the SSN, license number and card, and upload the ID. Ask yourself the customer source, own/rent, shop, siding and colors, and tax rate.</div>
              <RtoSheet fields={o.rto} />
            </details>
          )}
          <ErrorText error={status.error || delCard.error} />
          <div className="row-wrap mt" style={{ gap: 8 }}>
            {o.form !== "cash" && (o.rtoEnteredAt
              ? <button className="btn small" onClick={() => status.mutate({ rtoEntered: false })}>Undo "in RTO Streamline"</button>
              : <button className="btn small pri" onClick={() => status.mutate({ rtoEntered: true })}>✓ Entered in RTO Streamline</button>)}
            {o.status !== "processed" && <button className="btn small grn" onClick={() => status.mutate({ status: "processed" })}>✓ Done</button>}
            {o.status !== "new" && <button className="btn small" onClick={() => status.mutate({ status: "new" })}>Mark new again</button>}
            {o.status !== "canceled" && <button className="btn small" onClick={() => confirm("Mark this order canceled?") && status.mutate({ status: "canceled" })}>Canceled</button>}
            {!o.cardDeletedAt && (o.files.some((f) => f.kind === "card") || a.cardCode) && (
              <button className="btn small danger" onClick={() => confirm("Delete the card picture and security code for good? Do this after the card is charged.") && delCard.mutate()}>Delete card info</button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Inventory: a building's three order links to copy and send. */
export function OrderLinks({ itemId }: { itemId: string }) {
  const [show, setShow] = useState(false);
  const q = useQuery({ queryKey: ["order-links", itemId], queryFn: () => api.get<Record<OrderForm, string>>(`/orders/links/${itemId}`), enabled: show });
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (k: OrderForm) => {
    const url = q.data![k];
    try { if (navigator.share && /iPhone|Android/i.test(navigator.userAgent)) await navigator.share({ url, title: ORDER_FORM_LABELS[k] }); else await navigator.clipboard.writeText(url); } catch { /* cancelled */ }
    setCopied(k); setTimeout(() => setCopied(null), 1500);
  };
  return (
    <div className="mt">
      <button className="btn small" onClick={() => setShow(!show)}>📝 Order forms</button>
      {show && (
        <div className="row-wrap mt-xs" style={{ gap: 6 }}>
          {q.data ? (Object.keys(ORDER_FORM_LABELS) as OrderForm[]).map((k) => (
            <span key={k} className="row" style={{ gap: 4 }}>
              <button className="btn small pri" onClick={() => copy(k)}>{copied === k ? "✓ Copied" : `Copy: ${ORDER_FORM_LABELS[k]}`}</button>
              <a className="btn small" href={q.data[k]} target="_blank" rel="noreferrer">Open</a>
            </span>
          )) : <span className="muted small">{q.isError ? "Couldn't make the links." : "Loading…"}</span>}
        </div>
      )}
    </div>
  );
}
