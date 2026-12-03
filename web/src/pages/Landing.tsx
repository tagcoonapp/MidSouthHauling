import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { compressImage } from "../util";

const STYLES = ["Utility shed", "Lofted barn", "Cabin", "Garage", "Greenhouse / other", "Not sure"];
const SITTING = ["On blocks", "On the ground / skids", "On a concrete slab", "Not sure"];
const WIDTHS = [8, 10, 12, 14, 16];
const PHONE = "(256) 399-3562";
const PHONE_TEL = "+12563993562";

/** Public homepage (midsouthsheds.com): an ad for private shed moves with a quote request form. */
export function Landing() {
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    setFiles((f) => [...f, ...Array.from(list)].slice(0, 8));
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setErr("");
    if (!files.length) { setErr("Please add at least one photo of the building."); return; }
    setSending(true);
    try {
      const fd = new FormData(e.currentTarget);
      fd.delete("photos");
      for (const f of files) fd.append("photos", await compressImage(f));
      const res = await fetch("/api/public/inquiries", { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
      setDone(true);
      window.scrollTo({ top: formRef.current?.offsetTop ?? 0, behavior: "smooth" });
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Something went wrong. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="landing">
      <header className="ld-hero">
        <div className="ld-wrap">
          <div className="ld-top">
            <div className="ld-brand"><img src="/img/logo-icon.svg" alt="" width={40} height={40} /> <span>Mid South <b>Hauling</b></span></div>
            <a className="ld-phone-top" href={`tel:${PHONE_TEL}`}>📞 {PHONE}</a>
          </div>
          <div className="ld-hero-grid">
            <div>
              <h1>Need your shed moved?<br />We'll haul it for you.</h1>
              <p className="ld-sub">Sheds, cabins, garages and portable buildings, moved by experienced building haulers with the right truck and trailer for the job.</p>
              <div className="ld-ctas">
                <button className="ld-cta" onClick={() => formRef.current?.scrollIntoView({ behavior: "smooth" })}>Get a free quote</button>
                <a className="ld-cta ghost" href={`tel:${PHONE_TEL}`}>📞 Call {PHONE}</a>
              </div>
              <p className="ld-small">Send a few photos and the addresses, or just give us a call.</p>
            </div>
            <img className="ld-hero-img" src="/img/truck-lofted-barn.jpg" alt="Mid South Hauling truck towing a lofted barn cabin" />
          </div>
        </div>
      </header>

      <section className="ld-wrap ld-steps">
        <div className="ld-step"><span>1</span><h3>Tell us about it</h3><p>Where the building is, where it's going, and its size.</p></div>
        <div className="ld-step"><span>2</span><h3>Send photos</h3><p>All four sides and anything around it, so we know what we're working with.</p></div>
        <div className="ld-step"><span>3</span><h3>Get your quote</h3><p>We'll look it over and call you with a price and a date.</p></div>
      </section>

      <section className="ld-wrap ld-gallery">
        <h2>Recent moves</h2>
        <div className="ld-gallery-grid">
          <img src="/img/freightliner.jpg" alt="Mid South Hauling Freightliner flatbed truck" loading="lazy" />
          <img src="/img/truck-black-shed.jpg" alt="Black utility shed loaded on our trailer behind the red truck" loading="lazy" />
        </div>
      </section>

      <section className="ld-wrap ld-what">
        <h2>What we move</h2>
        <ul>
          <li>🏠 Storage sheds and utility buildings</li>
          <li>🏚️ Lofted barns and cabins</li>
          <li>🚗 Portable garages</li>
          <li>📦 Moving one across the yard, across town, or to a new property</li>
        </ul>
      </section>

      <section className="ld-wrap" ref={formRef as React.RefObject<HTMLElement>}>
        <div className="ld-card">
          {done ? (
            <div className="ld-done">
              <h2>✅ Thanks! We got your request.</h2>
              <p>We'll look over the photos and call you with a quote soon.</p>
              <button className="btn" onClick={() => { setDone(false); setFiles([]); }}>Send another request</button>
            </div>
          ) : (
            <form className="form ld-form" onSubmit={submit}>
              <h2>Request a free quote</h2>
              {/* Spam trap: hidden from people. */}
              <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hp" aria-hidden="true" />
              <div className="grid2">
                <label>Your name *<input name="name" required autoComplete="name" /></label>
                <label>Phone *<input name="phone" required type="tel" autoComplete="tel" placeholder="(256) 555-0123" /></label>
                <label className="span2">Email<input name="email" type="email" autoComplete="email" /></label>
                <label className="span2">Where is the building now? *<input name="pickupAddress" required placeholder="Street address, city, state" /></label>
                <label className="span2">Where is it going? *<input name="dropoffAddress" required placeholder="Street address, city, state" /></label>
                <label>Width (ft)
                  <select name="width" defaultValue=""><option value="">Not sure</option>{WIDTHS.map((w) => <option key={w} value={w}>{w} ft</option>)}</select>
                </label>
                <label>Length (ft)<input name="length" inputMode="numeric" placeholder="e.g. 24" /></label>
                <label>Type of building
                  <select name="style" defaultValue=""><option value="">Choose…</option>{STYLES.map((s) => <option key={s}>{s}</option>)}</select>
                </label>
                <label>What is it sitting on?
                  <select name="sittingOn" defaultValue=""><option value="">Choose…</option>{SITTING.map((s) => <option key={s}>{s}</option>)}</select>
                </label>
                <label className="span2">Anything in the way at either place?
                  <textarea name="accessNotes" rows={3} placeholder="Fences, gates, trees, power lines, slopes, soft ground, tight turns, how close a truck can get…" />
                </label>
                <label>Preferred date<input name="preferredDate" type="date" /></label>
                <label>How did you hear about us?<input name="heardFrom" /></label>
                <label className="span2">Anything else we should know?<textarea name="notes" rows={2} /></label>
              </div>

              <div className="ld-photos">
                <div className="ld-photo-head">
                  <b>Photos of the building *</b>
                  <span className="muted small">All four sides, the floor/skids if you can, and what's around it. Up to 8.</span>
                </div>
                <input ref={fileInput} type="file" name="photos" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
                <div className="ld-thumbs">
                  {files.map((f, i) => (
                    <div key={i} className="ld-thumb">
                      <img src={URL.createObjectURL(f)} alt={`Photo ${i + 1}`} />
                      <button type="button" aria-label="Remove photo" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button>
                    </div>
                  ))}
                  {files.length < 8 && <button type="button" className="ld-add" onClick={() => fileInput.current?.click()}>📷<span>Add photos</span></button>}
                </div>
              </div>

              {err && <div className="error">{err}</div>}
              <button className="ld-cta full" disabled={sending}>{sending ? "Sending…" : "Send my quote request"}</button>
              <p className="muted small">We'll only use your information to quote and schedule your move.</p>
            </form>
          )}
        </div>
      </section>

      <footer className="ld-foot">
        <div className="ld-wrap ld-foot-grid">
          <img src="/img/logo.svg" alt="Mid South Hauling, LLC" className="ld-foot-logo" />
          <div className="ld-foot-info">
            <a className="ld-phone" href={`tel:${PHONE_TEL}`}>📞 {PHONE}</a>
            <span>© {new Date().getFullYear()} Mid South Hauling, LLC · midsouthsheds.com</span>
            <Link to="/login" className="ld-login">Driver login</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
