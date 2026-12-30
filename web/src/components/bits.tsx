import { useEffect, useRef, useState, type ReactNode } from "react";
import { MAX_PHOTOS_PER_JOB, type CallStatus, type JobType, type Photo } from "../../../shared/domain";
import { callLabel, compressImage, jobTypeLabel } from "../util";

export function Logo({ light = false }: { light?: boolean }) {
  return (
    <span className="logo" style={{ color: light ? "#fff" : "var(--ink)" }}>
      <img src="/img/logo-icon.svg" alt="" width={28} height={28} style={{ background: "#fff", borderRadius: 6, padding: 2 }} />
      <span>
        Mid South <b>Hauling</b>
      </span>
    </span>
  );
}

export function JobTypePill({ type }: { type: JobType }) {
  return <span className={`pill jt-${type}`}>{jobTypeLabel(type)}</span>;
}

export function CallPill({ status, attempts }: { status: CallStatus; attempts?: number }) {
  return (
    <span className={`pill cs-${status}`}>
      <i className="dot" />
      {callLabel(status)}
      {status === "attempted" && attempts && attempts > 1 ? ` ×${attempts}` : ""}
    </span>
  );
}

export function StagePill({ stage }: { stage: string }) {
  const map: Record<string, [string, string]> = {
    pipeline: ["Pipeline", "st-pipeline"],
    scheduled: ["Scheduled", "st-scheduled"],
    submitted: ["Submitted", "st-submitted"],
    approved: ["Approved", "st-approved"],
  };
  const [label, cls] = map[stage] ?? [stage, ""];
  return <span className={`pill ${cls}`}>{label}</span>;
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error">{error instanceof Error ? error.message : String(error)}</div>;
}

/** Big "team haul" banner for drivers: names the other driver so they coordinate. */
export function TeamHaulBanner({ crew, me, big }: { crew: string[]; me?: string; big?: boolean }) {
  if (crew.length < 2) return null;
  const others = crew.filter((n) => n !== me);
  const partner = (others.length ? others : crew).join(" & ");
  return (
    <div className={`team-banner${big ? " big" : ""}`} role="note">
      <div className="tb-title">👥 TEAM HAUL with {partner}</div>
      <div className="tb-sub">{big ? `Call ${partner} and plan the day together before you head out. Only one of you needs to send the photos.` : `Coordinate with ${partner} before you head out.`}</div>
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal card${wide ? " wide" : ""}`} role="dialog" aria-label={title}>
        <div className="row modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Up to four photos with add/delete. Used by drivers on the job screen and by the scheduler in the job drawer. */
export function PhotoGrid({
  photos,
  editable,
  onUpload,
  onDelete,
  onReplace,
}: {
  photos: Photo[];
  editable: boolean;
  onUpload?: (f: File) => Promise<unknown>;
  onDelete?: (id: string) => Promise<unknown>;
  /** Swap one photo for a new one (office review). */
  onReplace?: (id: string, f: File) => Promise<unknown>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [view, setView] = useState<string | null>(null);
  const slotsLeft = MAX_PHOTOS_PER_JOB - photos.length;

  async function pick(files: FileList | null) {
    if (!files || !onUpload) return;
    setErr(null);
    setBusy(true);
    try {
      for (const f of [...files].slice(0, slotsLeft)) await onUpload(await compressImage(f));
      if (files.length > slotsLeft) setErr(new Error(`Only ${MAX_PHOTOS_PER_JOB} photos per job. Extra photos were skipped.`));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div>
      <div className="photo-grid">
        {photos.map((p) => (
          <div key={p.id} className="photo">
            <img src={p.url} alt="Job photo" loading="lazy" onClick={() => setView(p.url)} />
            {editable && onReplace && (
              <label className="photo-replace" title="Replace this photo">
                ⟳ Replace
                <input type="file" accept="image/*" hidden disabled={busy} onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setErr(null); setBusy(true);
                  try { await onReplace(p.id, await compressImage(f)); } catch (er) { setErr(er); } finally { setBusy(false); }
                }} />
              </label>
            )}
            {editable && onDelete && (
              <button
                className="photo-del"
                aria-label="Delete photo"
                onClick={async () => {
                  if (!confirm("Delete this photo?")) return;
                  try { await onDelete(p.id); } catch (e) { setErr(e); }
                }}
              >
                ✕
              </button>
            )}
          </div>
        ))}
        {editable && slotsLeft > 0 && (
          <button className="photo add" onClick={() => input.current?.click()} disabled={busy}>
            <span className="plus">{busy ? "…" : "＋"}</span>
            {busy ? "Uploading" : "Add photo"}
          </button>
        )}
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => pick(e.target.files)} />
      <ErrorText error={err} />
      {view && <Lightbox urls={photos.map((p) => p.url)} start={Math.max(0, photos.findIndex((p) => p.url === view))} onClose={() => setView(null)} />}
    </div>
  );
}

/** Light/dark switch, remembered on this device. */
export function ThemeToggle({ className = "link-light" }: { className?: string }) {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== "light");
  const flip = () => {
    const t = dark ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem("theme", t); } catch { /* private mode */ }
    setDark(!dark);
  };
  return <button className={className} style={className === "link-light" ? { display: "block", marginTop: 6 } : undefined} onClick={flip} title={dark ? "Light mode" : "Dark mode"}>{className === "link-light" ? (dark ? "☀️ Light mode" : "🌙 Dark mode") : dark ? "☀️" : "🌙"}</button>;
}

/** Full-size photo viewer: arrows, swipe, arrow keys and Esc; "2 of 4" so you know where you are. */
export function Lightbox({ urls, start, onClose }: { urls: string[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const n = urls.length;
  const go = (d: number) => setI((k) => (k + d + n) % n);
  const touchX = useRef<number | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "ArrowRight") go(1); else if (e.key === "ArrowLeft") go(-1); else if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="lightbox" onClick={onClose}
      onTouchStart={(e) => { touchX.current = e.touches[0]!.clientX; }}
      onTouchEnd={(e) => { const x0 = touchX.current; touchX.current = null; if (x0 === null || n < 2) return; const dx = e.changedTouches[0]!.clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); }}>
      <img src={urls[i]} alt={`Photo ${i + 1} of ${n}`} onClick={(e) => e.stopPropagation()} />
      {n > 1 && <>
        <button className="lb-prev" aria-label="Previous photo" onClick={(e) => { e.stopPropagation(); go(-1); }}>‹</button>
        <button className="lb-next" aria-label="Next photo" onClick={(e) => { e.stopPropagation(); go(1); }}>›</button>
        <div className="lb-count">{i + 1} of {n}</div>
      </>}
      <button className="lb-close" aria-label="Close" onClick={(e) => { e.stopPropagation(); onClose(); }}>✕</button>
    </div>
  );
}
