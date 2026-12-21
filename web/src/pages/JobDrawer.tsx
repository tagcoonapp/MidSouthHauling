import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CALL_STATUSES, FREE_DELIVERY_MILES, JOB_TYPES, notifiesCustomer, schedulingNotesFor, type CallStatus, type JobType, type Me, type OfficeJob, type TeamMember } from "../../../shared/domain";
import { api } from "../api";
import { CallPill, ErrorText, PhotoGrid, StagePill } from "../components/bits";
import { DownloadPhotos } from "../components/DownloadPhotos";
import { JobMessages } from "../components/CustomerMessages";
import { AddSchedulingNote, NotesWarning, useSchedulingNotes } from "./SchedulingNotes";
import { callLabel, fmtDateTime, fmtDay, jobTypeLabel, mapsUrl, money } from "../util";

export function JobDrawer({ id, me, drivers, onClose }: { id: string; me: Me; drivers: TeamMember[]; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["job", id], queryFn: () => api.get<OfficeJob>(`/jobs/${id}`) });
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [callNote, setCallNote] = useState("");
  const [planDay, setPlanDay] = useState("");
  const [planDriver, setPlanDriver] = useState("");
  const pdfInput = useRef<HTMLInputElement>(null);

  useEffect(() => setEdit({}), [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const after = (job: OfficeJob) => {
    qc.setQueryData(["job", id], job);
    qc.invalidateQueries({ queryKey: ["board"] });
    qc.invalidateQueries({ queryKey: ["pending"] });
  };
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch<OfficeJob>(`/jobs/${id}`, body),
    onSuccess: (j) => { after(j); setSavedAt(Date.now()); setTimeout(() => setSavedAt((t) => (t && Date.now() - t >= 2400 ? null : t)), 2500); },
  });
  const del = useMutation({
    mutationFn: () => api.del(`/jobs/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["board"] }); onClose(); },
  });
  const reopen = useMutation({
    mutationFn: async () => {
      const reason = prompt("Reopen this job to fix its expense? It goes back to Pending, where you can change the job type and anything else, then approve it again.\n\nWhat's wrong? (optional)");
      if (reason === null) return null;
      try { return await api.post<OfficeJob>(`/jobs/${id}/reopen`, { reason }); }
      catch (e) {
        const entered = !!(e as { body?: { entered?: boolean } }).body?.entered;
        if (!entered) throw e;
        return confirm((e as Error).message) ? api.post<OfficeJob>(`/jobs/${id}/reopen`, { reason, force: true }) : null;
      }
    },
    onSuccess: (j) => { if (!j) return; after(j); qc.invalidateQueries({ queryKey: ["completed"] }); },
  });
  const uploadPdf = useMutation({
    mutationFn: (file: File) => { const fd = new FormData(); fd.append("file", file); return api.put<OfficeJob>(`/jobs/${id}/pdf`, fd); },
    onSuccess: after,
  });

  const job = q.data;
  const canEdit = me.permissions.editSchedule;
  const schedNotes = useSchedulingNotes(canEdit).data ?? [];
  const locked = job ? job.stage === "submitted" || job.stage === "approved" : true;
  const field = (k: keyof OfficeJob, label: string, opts: { area?: boolean; money?: boolean } = {}) => {
    if (!job) return null;
    const original = opts.money ? (job.balanceCents === null ? "" : String(job.balanceCents / 100)) : String(job[k] ?? "");
    const val = edit[k] ?? original;
    const props = {
      value: val,
      disabled: !canEdit,
      onChange: (e: { target: { value: string } }) => setEdit({ ...edit, [k]: e.target.value }),
      onBlur: () => {
        if (edit[k] === undefined || edit[k] === original) return;
        patch.mutate({ [opts.money ? "balance" : k]: edit[k] }, { onSuccess: () => setEdit((x) => { const { [k]: _, ...rest } = x; return rest; }) });
      },
    };
    return <label className={opts.area ? "span2" : ""}>{label}{opts.area ? <textarea rows={2} {...props} /> : <input {...props} />}</label>;
  };

  return (
    <div className="drawer-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-label="Job details">
        {!job ? (
          <div className="muted pad">{q.isError ? "Couldn't load this job." : "Loading…"}</div>
        ) : (
          <>
            <div className="row drawer-head">
              <div>
                <h2>{job.customerName}</h2>
                <div className="row-wrap" style={{ marginTop: 4 }}>
                  <StagePill stage={job.stage} />
                  {job.scheduledDate && <span className="muted small">{fmtDay(job.scheduledDate)}{job.scheduledTime ? ` · ${job.scheduledTime}` : ""}</span>}
                  {job.driverName && <span className="small"><i className="dot" style={{ background: job.driverColor ?? "#999" }} /> {job.driverName}</span>}
                  {job.helperDriverName && <span className="small"><i className="dot" style={{ background: job.helperDriverColor ?? "#999" }} /> + {job.helperDriverName}</span>}
                  {(job.address || job.city) && <a className="small drawer-dir" href={mapsUrl(job.address, job.city)} target="_blank" rel="noreferrer">📍 Directions</a>}
                </div>
              </div>
              <span className="row" style={{ gap: 8 }}>
                {patch.isPending ? <span className="save-flag">Saving…</span> : savedAt ? <span className="save-flag ok">✓ Saved</span> : null}
                <button className="icon-btn" onClick={onClose} aria-label="Close">✕</button>
              </span>
            </div>
            <ErrorText error={patch.error || del.error || uploadPdf.error || reopen.error} />
            {(job.jobType === "new" || job.jobType === "used") && job.stage !== "approved" && <MileageFee jobId={job.id} canEdit={canEdit} />}
            {job.stage === "approved" && me.permissions.approveExpenses && (
              <div className="reopen-box">
                <span>Approved jobs are locked. Wrong job type, serial or amount?</span>
                <button className="btn small pri" disabled={reopen.isPending} onClick={() => reopen.mutate()}>✏️ Edit expense</button>
              </div>
            )}
            {job.stage === "submitted" && (job.events ?? [])[0]?.kind === "reopened" && (
              <div className="reopen-box">Reopened: fix what's wrong here, then approve it again on the <Link to="/pending">Pending</Link> page.</div>
            )}

            <section className="drawer-sec details-sec" id="job-details">
              <div className="row"><h3 style={{ margin: 0 }}>✏️ Job details</h3>{canEdit && <span className="muted small">Change any box; it saves when you click away.</span>}</div>
              <div style={{ height: 8 }} />
              <div className="form grid2">
                {field("customerName", "Customer name")}
                {field("phone", "Phone")}
                {field("email", "Customer email")}
                {field("address", "Address")}
                {field("city", "City")}
                {field("serial", "Serial #")}
                {field("building", "Building")}
                {me.permissions.viewFinancial && field("balanceCents", `Balance owed (${money(job.balanceCents)})`, { money: true })}
                <label>Job type
                  <select value={job.jobType} disabled={!canEdit || job.stage === "approved"} onChange={(e) => patch.mutate({ jobType: e.target.value as JobType })}>
                    {JOB_TYPES.map((t) => <option key={t} value={t}>{jobTypeLabel(t)}</option>)}
                  </select>
                </label>
                {field("officeNotes", "Notes for the driver", { area: true })}
                {(job.jobType === "repo" || job.jobType === "attempted_repo") && field("tloNotes", "TLO addresses (one per line; the driver sees these)", { area: true })}
              </div>
              <div className="row-wrap mt">
                {job.hasPdf && <a className="btn small" href={`/api/jobs/${job.id}/pdf`} target="_blank" rel="noreferrer">📄 View customer PDF</a>}
                {canEdit && <button className="btn small" onClick={() => pdfInput.current?.click()} disabled={uploadPdf.isPending}>{uploadPdf.isPending ? "Uploading…" : job.hasPdf ? "Replace PDF" : "Upload customer PDF"}</button>}
                <input ref={pdfInput} type="file" accept="application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadPdf.mutate(f); e.target.value = ""; }} />
              </div>
            </section>

            {canEdit && notifiesCustomer(job.jobType) && <JobMessages jobId={job.id} />}

            {canEdit && !locked && (
              <section className="drawer-sec">
                <h3>Calls</h3>
                <div className="row-wrap">
                  {CALL_STATUSES.map((s) => (
                    <button
                      key={s}
                      className={`btn small cs-btn cs-${s}${job.callStatus === s ? " on" : ""}`}
                      onClick={() => { patch.mutate({ callStatus: s as CallStatus, callNote }); setCallNote(""); }}
                    >
                      {s === "attempted" ? "Log attempt" : callLabel(s)}
                    </button>
                  ))}
                </div>
                <input className="mt" placeholder="Optional note for the call log (e.g. left voicemail)" value={callNote} onChange={(e) => setCallNote(e.target.value)} />
                <div className="muted small mt">Current: <CallPill status={job.callStatus} attempts={job.callAttempts} /> · {job.callAttempts} attempt{job.callAttempts === 1 ? "" : "s"}</div>
              </section>
            )}

            {canEdit && !locked && (
              <section className="drawer-sec">
                <h3>Schedule</h3>
                {job.stage === "pipeline" ? (
                  <div className="form grid2">
                    <label>Day<input type="date" value={planDay} onChange={(e) => setPlanDay(e.target.value)} /></label>
                    <label>Driver
                      <select value={planDriver} onChange={(e) => setPlanDriver(e.target.value)}>
                        <option value="">Pick a driver…</option>
                        {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                    </label>
                    <div className="span2 row-end">
                      <button className="btn pri small" disabled={!planDay || !planDriver || patch.isPending} onClick={() => patch.mutate({ scheduledDate: planDay, driverId: planDriver })}>Put on the calendar</button>
                    </div>
                  </div>
                ) : (
                  <div className="form grid2">
                    <label>Day<input type="date" value={job.scheduledDate ?? ""} onChange={(e) => e.target.value && patch.mutate({ scheduledDate: e.target.value })} /></label>
                    <label>Driver
                      <select value={job.driverId ?? ""} onChange={(e) => e.target.value && patch.mutate({ driverId: e.target.value })}>
                        {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                    </label>
                    {field("scheduledTime", "Time")}
                    <label>👥 Second driver (team haul)
                      <select value={job.helperDriverId ?? ""} onChange={(e) => patch.mutate({ helperDriverId: e.target.value || null })}>
                        <option value="">None, one driver</option>
                        {drivers.filter((d) => d.id !== job.driverId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select>
                    </label>
                    {job.helperDriverId && (
                      <p className="muted small span2">Shows on both drivers' schedules. Either one can send the photos; once one submits, it's done for both. One expense; pay goes to {job.driverName}.</p>
                    )}
                    {job.jobType !== "inv_haul" && (
                      <div style={{ alignSelf: "end" }}>
                        <button className="btn small" onClick={() => patch.mutate({ scheduledDate: null })}>Move back to pipeline (clears driver)</button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {canEdit && (
              <section className="drawer-sec">
                <h3>Scheduling notes <span className="muted small">(office only, drivers don't see these)</span></h3>
                <NotesWarning notes={schedulingNotesFor(schedNotes, job)} />
                <AddSchedulingNote jobs={[]} fixedJob={job} />
              </section>
            )}


            {(job.stage !== "pipeline" || job.photos.length > 0) && (
              <section className="drawer-sec">
                <div className="row">
                  <h3 style={{ margin: 0 }}>Driver photos & notes</h3>
                  <span className="row-wrap" style={{ gap: 6 }}>
                    {job.photos.length > 0 && <Link className="btn small" to={`/photos/${job.id}`}>🖼 Photos page</Link>}
                    <DownloadPhotos job={job} small />
                  </span>
                  {me.role === "scheduler" && job.stage === "scheduled" && (
                    <Link className="btn small pri" to={`/job/${job.id}`}>Fill in driver steps</Link>
                  )}
                </div>
                <div style={{ height: 10 }} />
                <PhotoGrid
                  photos={job.photos}
                  editable={me.role === "scheduler" && (job.stage === "scheduled" || job.stage === "submitted")}
                  onUpload={async (f) => { const fd = new FormData(); fd.append("file", f); await api.post(`/jobs/${id}/photos`, fd); await q.refetch(); }}
                  onDelete={async (pid) => { await api.del(`/photos/${pid}`); await q.refetch(); }}
                />
                {job.driverNotes ? <div className="note-box mt"><b>Driver notes:</b> {job.driverNotes}</div> : <div className="muted small mt">No driver notes yet.</div>}
              </section>
            )}

            <section className="drawer-sec">
              <h3>History</h3>
              <ul className="events">
                {(job.events ?? []).map((e) => (
                  <li key={e.id}><span className="muted small">{fmtDateTime(e.createdAt)} · {e.userName}</span><div>{e.detail}</div></li>
                ))}
              </ul>
            </section>

            {canEdit && !locked && (
              <div className="pad-y">
                <button className="btn danger small" onClick={() => confirm("Delete this job? This can't be undone.") && del.mutate()}>Delete job</button>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}

/** Far delivery: the mileage fee ($4.50 a mile over 50), big at the top so it's in front of you on the call. */
function MileageFee({ jobId, canEdit }: { jobId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["mileage-fee", jobId], queryFn: () => api.get<{ miles: number | null; feeCents: number; off: boolean; lot: string }>(`/far-deliveries/job/${jobId}`) });
  const set = useMutation({
    mutationFn: (off: boolean) => api.post(`/far-deliveries/job/${jobId}/fee`, { off }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["mileage-fee", jobId] }); qc.invalidateQueries({ queryKey: ["board"] }); },
  });
  const d = q.data;
  if (!d || !d.feeCents) return null;
  const over = (d.miles ?? 0) - FREE_DELIVERY_MILES;
  if (d.off) return (
    <div className="mileage-off small">Mileage fee removed ({d.miles} mi from {d.lot || "the lot"}). {canEdit && <button className="link-btn small" onClick={() => set.mutate(false)}>Put it back</button>}</div>
  );
  return (
    <div className="mileage-fee" role="alert">
      <div>
        <div className="mf-label">📏 MILEAGE FEE</div>
        <div className="mf-amount">{money(d.feeCents)}</div>
        <div className="mf-why">{d.miles} road miles from {d.lot || "the lot"}: {over} over {FREE_DELIVERY_MILES} × $4.50</div>
      </div>
      {canEdit && <button className="btn small" disabled={set.isPending} onClick={() => confirm("Remove the mileage fee for this job?") && set.mutate(true)}>Remove fee</button>}
    </div>
  );
}
