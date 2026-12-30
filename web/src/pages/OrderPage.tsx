import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BLOCKS_CHOICES, BLOCKS_TEXT, BLOCK_GUIDE, EMPLOYMENT_CHOICES, ORDER_AGREEMENTS, ORDER_FILES, ORDER_FORM_LABELS, PAY_PLANS,
  isOrderForm, orderProblems, type Address, type AgreementKey, type OrderAnswers, type OrderForm, type PayPlan, type Person,
} from "../../../shared/orders";
import { api } from "../api";
import { compressImage } from "../util";
import "./order.css";

interface BuildingInfo {
  title: string; building: string; serial: string; condition: string; lot: string; available: boolean;
  cashCents: number | null; downCents: number | null; monthlyCents: number | null; photo: string | null;
}
const usd = (c: number | null) => (c === null ? "—" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: c % 100 ? 2 : 0 }));
const noPerson: Person = { first: "", last: "" };
const noAddr: Address = { street: "", street2: "", city: "", state: "AL", zip: "" };

/** Public order form for one building (no sign-in). /order/<token>?f=cash|rto_card|rto */
export function OrderPage() {
  const token = window.location.pathname.split("/")[2] ?? "";
  const f0 = new URLSearchParams(window.location.search).get("f");
  const [form, setForm] = useState<OrderForm | null>(isOrderForm(f0) ? f0 : null);
  const q = useQuery({ queryKey: ["order-building", token], queryFn: () => api.get<BuildingInfo>(`/public/orders/${token}`), retry: false });

  const [a, setA] = useState<OrderAnswers>({ name: noPerson, email: "", phone: "", address: noAddr, blocks: "", agreed: [],
    ref1: noPerson, ref2: noPerson, ref1Phone: "", ref2Phone: "", employerAddress: { ...noAddr, state: "" }, ssn: "", employerName: "", employerPhone: "", employment: "", cardCode: "" });
  const set = <K extends keyof OrderAnswers>(k: K, v: OrderAnswers[K]) => setA((x) => ({ ...x, [k]: v }));
  const [files, setFiles] = useState<Record<string, File>>({});
  const sig = useRef<SignaturePadHandle>(null);
  const [signed, setSigned] = useState(false);
  const [tried, setTried] = useState(false);

  const send = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append("form", form!);
      fd.append("answers", JSON.stringify(a));
      for (const [k, f] of Object.entries(files)) fd.append(k, f);
      const blob = await sig.current!.toBlob();
      if (blob) fd.append("signature", new File([blob], "signature.png", { type: "image/png" }));
      return api.post(`/public/orders/${token}`, fd);
    },
    onSuccess: () => window.scrollTo(0, 0),
  });

  if (q.isLoading) return <div className="order-page"><div className="op-card pad">Loading…</div></div>;
  if (q.isError || !q.data) return <div className="order-page"><Header /><div className="op-card pad">This order link isn't valid. Ask the dealer for a new one.</div></div>;
  const b = q.data;

  if (send.isSuccess) return (
    <div className="order-page"><Header />
      <div className="op-card pad center">
        <h2>Thank you! Your order was sent.</h2>
        <p>We'll be in touch soon about your {b.building || "building"}. Questions? Call or text Brett at <a href="tel:2563993562">(256) 399-3562</a>.</p>
      </div>
    </div>
  );

  const problems = form ? orderProblems(form, a, new Set(Object.keys(files)), signed) : [];
  const submit = () => { setTried(true); if (!problems.length) send.mutate(); };

  return (
    <div className="order-page">
      <Header />
      <div className="op-card building">
        {b.photo && <img src={b.photo} alt="" />}
        <div>
          <div className="op-title">{b.title}</div>
          <div className="op-sub">{[b.building, b.condition === "used" ? "Used" : "New", b.lot && `${b.lot} lot`].filter(Boolean).join(" · ")}</div>
          {b.serial && <div className="op-sub">Serial {b.serial}</div>}
          <div className="op-prices">
            <span><small>Cash price</small><b>{usd(b.cashCents)}</b></span>
            <span><small>Rent to own</small><b>{usd(b.downCents)} down</b></span>
            <span><small>Monthly</small><b>{b.monthlyCents === null ? "—" : `${usd(b.monthlyCents)} + tax`}</b></span>
          </div>
          {!b.available && <div className="op-warn">This building may already be sold. The dealer will let you know.</div>}
        </div>
      </div>

      <div className="op-card pad">
        <h2 className="op-h">Order Your Building Today!!</h2>
        {/* The link the dealer sends picks the form; customers only see the switcher on a link without one. */}
        {!isOrderForm(f0) && (
          <>
            <div className="op-choose">
              {(Object.keys(ORDER_FORM_LABELS) as OrderForm[]).map((k) => (
                <button key={k} type="button" className={form === k ? "on" : ""} onClick={() => setForm(k)}>{ORDER_FORM_LABELS[k]}</button>
              ))}
            </div>
            {!form && <p className="op-muted">Pick how you'd like to buy it.</p>}
          </>
        )}
      </div>

      {form && (
        <form className="op-card pad op-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Row label="Name" req><div className="two"><input placeholder="First Name" value={a.name.first} onChange={(e) => set("name", { ...a.name, first: e.target.value })} autoComplete="given-name" /><input placeholder="Last Name" value={a.name.last} onChange={(e) => set("name", { ...a.name, last: e.target.value })} autoComplete="family-name" /></div></Row>
          <Row label="E-mail" req><input type="email" placeholder="example@example.com" value={a.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" /></Row>
          <Row label="Phone Number" req><input type="tel" placeholder="(000) 000-0000" value={a.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="tel" /></Row>
          <Row label="Delivery Address" req><AddressFields v={a.address} onChange={(v) => set("address", v)} /></Row>

          {form === "cash" && (
            <Row label="How would you like to pay?" req>
              {(Object.keys(PAY_PLANS) as PayPlan[]).map((k) => (
                <label key={k} className="op-choice"><input type="radio" name="plan" checked={a.payPlan === k} onChange={() => set("payPlan", k)} /> {PAY_PLANS[k]}{b.cashCents !== null && k === "half" ? ` (${usd(Math.round(b.cashCents / 2))} now)` : b.cashCents !== null ? ` (${usd(b.cashCents)})` : ""}</label>
              ))}
            </Row>
          )}

          {form !== "cash" && (
            <>
              <Row label="Social Security Number" req><input inputMode="numeric" placeholder="000-00-0000" value={a.ssn} onChange={(e) => set("ssn", e.target.value)} autoComplete="off" /></Row>
              <Row label="Reference 1 Name" req><div className="two"><input placeholder="First Name" value={a.ref1!.first} onChange={(e) => set("ref1", { ...a.ref1!, first: e.target.value })} /><input placeholder="Last Name" value={a.ref1!.last} onChange={(e) => set("ref1", { ...a.ref1!, last: e.target.value })} /></div></Row>
              <Row label="Reference 1 Phone number" req><input type="tel" value={a.ref1Phone} onChange={(e) => set("ref1Phone", e.target.value)} /></Row>
              <Row label="Reference 2 Name" req><div className="two"><input placeholder="First Name" value={a.ref2!.first} onChange={(e) => set("ref2", { ...a.ref2!, first: e.target.value })} /><input placeholder="Last Name" value={a.ref2!.last} onChange={(e) => set("ref2", { ...a.ref2!, last: e.target.value })} /></div></Row>
              <Row label="Reference 2 Phone Number" req><input type="tel" value={a.ref2Phone} onChange={(e) => set("ref2Phone", e.target.value)} /></Row>
              <Row label="Employer Name"><input value={a.employerName} onChange={(e) => set("employerName", e.target.value)} /></Row>
              <Row label="Employer Address"><AddressFields v={a.employerAddress!} onChange={(v) => set("employerAddress", v)} /></Row>
              <Row label="Employer Phone Number"><input type="tel" value={a.employerPhone} onChange={(e) => set("employerPhone", e.target.value)} /></Row>
              <Row label="">
                {EMPLOYMENT_CHOICES.map((k) => <label key={k} className="op-choice"><input type="radio" name="emp" checked={a.employment === k} onChange={() => set("employment", k)} /> {k}</label>)}
              </Row>
            </>
          )}

          <p className="op-note">Please upload a picture of your Driver's License{form === "rto" ? " and a second ID with your name on it. (Second ID does not have to be a photo ID)" : form === "rto_card" ? " and a second ID with your name on it. (Second ID should be a debit card)" : "."}</p>
          {ORDER_FILES[form].map((f) => (
            <Row key={f.kind} label={f.label} req={f.required}>
              <label className="op-upload">
                <input type="file" accept="image/*,application/pdf" onChange={async (e) => {
                  const file = e.target.files?.[0]; if (!file) return;
                  const small = file.type.startsWith("image/") ? await compressImage(file) : file;
                  setFiles((x) => ({ ...x, [f.kind]: small }));
                }} />
                {files[f.kind] ? <span>✓ {files[f.kind]!.name}</span> : <span>📷 Take or choose a picture</span>}
              </label>
            </Row>
          ))}
          {form === "rto_card" && <Row label="Security number (3 numbers on the back)"><input inputMode="numeric" maxLength={4} value={a.cardCode} onChange={(e) => set("cardCode", e.target.value.replace(/\D/g, ""))} autoComplete="off" style={{ maxWidth: 120 }} /></Row>}

          <hr />
          <Agree k="consent" a={a} setA={setA} />
          <hr />
          <table className="op-blocks"><tbody>
            <tr>{BLOCK_GUIDE.map(([l]) => <td key={l}>{l}</td>)}</tr>
            <tr>{BLOCK_GUIDE.map(([l, n]) => <td key={l}>{n}</td>)}</tr>
          </tbody></table>
          <p className="op-note">{BLOCKS_TEXT}</p>
          <Row label="" req>
            {BLOCKS_CHOICES.map((k) => <label key={k} className="op-choice"><input type="radio" name="blocks" checked={a.blocks === k} onChange={() => set("blocks", k)} /> {k}</label>)}
          </Row>
          <hr />
          <Agree k="path" a={a} setA={setA} />
          <hr />
          <Agree k="rep" a={a} setA={setA} />
          <hr />
          <Agree k="cancel" a={a} setA={setA} />
          <hr />
          <Row label="Signature" req><SignaturePad ref={sig} onChange={setSigned} /></Row>

          {tried && problems.length > 0 && <div className="op-error">Please fill in {problems.join(", ")}.</div>}
          {send.isError && <div className="op-error">{(send.error as Error).message}</div>}
          <button className="op-submit" disabled={send.isPending}>{send.isPending ? "Sending…" : "Submit"}</button>
        </form>
      )}
    </div>
  );
}

function Header() {
  return <div className="op-header"><img src="/img/premier-logo.png" alt="Premier Portable Buildings" /></div>;
}

function Row({ label, req, children }: { label: string; req?: boolean; children: React.ReactNode }) {
  return <div className="op-row">{label && <div className="op-label">{label}{req && <span className="op-req"> *</span>}</div>}{children}</div>;
}

function AddressFields({ v, onChange }: { v: Address; onChange: (v: Address) => void }) {
  const s = (k: keyof Address) => (e: { target: { value: string } }) => onChange({ ...v, [k]: e.target.value });
  return (
    <div className="op-addr">
      <input placeholder="Street Address" value={v.street} onChange={s("street")} autoComplete="address-line1" />
      <input placeholder="Street Address Line 2" value={v.street2} onChange={s("street2")} autoComplete="address-line2" />
      <div className="two"><input placeholder="City" value={v.city} onChange={s("city")} autoComplete="address-level2" /><input placeholder="State" value={v.state} onChange={s("state")} autoComplete="address-level1" /></div>
      <input placeholder="Zip Code" inputMode="numeric" value={v.zip} onChange={s("zip")} autoComplete="postal-code" style={{ maxWidth: 180 }} />
    </div>
  );
}

function Agree({ k, a, setA }: { k: AgreementKey; a: OrderAnswers; setA: React.Dispatch<React.SetStateAction<OrderAnswers>> }) {
  const on = a.agreed.includes(k);
  return (
    <div className="op-row">
      <div className="op-label">{ORDER_AGREEMENTS[k]}<span className="op-req"> *</span></div>
      <label className="op-choice"><input type="checkbox" checked={on} onChange={() => setA((x) => ({ ...x, agreed: on ? x.agreed.filter((y) => y !== k) : [...x.agreed, k] }))} /> I have read and agree with the above statement</label>
    </div>
  );
}

interface SignaturePadHandle { toBlob: () => Promise<Blob | null> }
const SignaturePad = forwardRef<SignaturePadHandle, { onChange: (signed: boolean) => void }>(function SignaturePad({ onChange }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const any = useRef(false);
  useEffect(() => {
    const c = canvas.current!;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const ctx = c.getContext("2d")!; ctx.scale(ratio, ratio); ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.strokeStyle = "#111";
  }, []);
  useImperativeHandle(ref, () => ({ toBlob: () => new Promise((res) => (any.current ? canvas.current!.toBlob(res, "image/png") : res(null))) }));
  const pos = (e: React.PointerEvent) => { const r = canvas.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const ctx = () => canvas.current!.getContext("2d")!;
  return (
    <div className="op-sig">
      <canvas ref={canvas}
        onPointerDown={(e) => { drawing.current = true; canvas.current!.setPointerCapture(e.pointerId); const [x, y] = pos(e); ctx().beginPath(); ctx().moveTo(x, y); }}
        onPointerMove={(e) => { if (!drawing.current) return; const [x, y] = pos(e); ctx().lineTo(x, y); ctx().stroke(); if (!any.current) { any.current = true; onChange(true); } }}
        onPointerUp={() => { drawing.current = false; }} />
      <button type="button" className="op-clear" onClick={() => { const c = canvas.current!; ctx().clearRect(0, 0, c.width, c.height); any.current = false; onChange(false); }}>Clear</button>
    </div>
  );
});
