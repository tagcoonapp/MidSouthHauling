import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { baseCustomerName, type OfficeJob, type SchedulingNote } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "../components/bits";
import { fmtDateTime, fmtDay } from "../util";

export function useSchedulingNotes(enabled = true) {
  return useQuery({ queryKey: ["scheduling-notes"], queryFn: () => api.get<SchedulingNote[]>("/scheduling-notes"), enabled, staleTime: 30_000 });
}

/** Yellow box listing a customer's scheduling notes (shown when scheduling them). */
export function NotesWarning({ notes }: { notes: SchedulingNote[] }) {
  if (!notes.length) return null;
  return (
    <div className="sched-warn">
      <b>🗒 Scheduling note{notes.length > 1 ? "s" : ""} for this customer</b>
      {notes.map((n) => (
        <div key={n.id} className="sched-warn-item">
          “{n.text}”
          <div className="muted small">{n.author} · {fmtDateTime(n.createdAt)}</div>
        </div>
      ))}
    </div>
  );
}

/** Add a note for a customer; pick them from the job list (or type a name). */
export function AddSchedulingNote({ jobs, fixedJob, onAdded }: { jobs: OfficeJob[]; fixedJob?: OfficeJob; onAdded?: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [remindOn, setRemindOn] = useState("");
  const match = fixedJob ?? jobs.find((j) => j.customerName.toLowerCase() === name.trim().toLowerCase());
  const add = useMutation({
    mutationFn: () => api.post("/scheduling-notes", { jobId: match?.id ?? null, customerName: fixedJob ? fixedJob.customerName : name, text, remindOn: remindOn || null }),
    onSuccess: () => { setName(""); setText(""); setRemindOn(""); qc.invalidateQueries({ queryKey: ["scheduling-notes"] }); onAdded?.(); },
  });
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
      {!fixedJob && (
        <label>Customer
          <input list="sched-note-jobs" value={name} onChange={(e) => setName(e.target.value)} placeholder="Start typing a name from the job list" required />
          <datalist id="sched-note-jobs">{jobs.map((j) => <option key={j.id} value={j.customerName}>{j.stage === "pipeline" ? "Pipeline" : j.scheduledDate ? fmtDay(j.scheduledDate) : ""}</option>)}</datalist>
          {name.trim() && <span className="muted small">{match ? "✓ Linked to this job" : "Not on the job list. The note will match any job with this name."}</span>}
        </label>
      )}
      <label>Note
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Customer won't be ready for delivery until the 12th" required />
      </label>
      <label>Remind me on <span className="muted small">(optional: texts the office phone that morning and shows on the Schedule page until it's done)</span>
        <input type="date" value={remindOn} onChange={(e) => setRemindOn(e.target.value)} style={{ maxWidth: 200 }} />
      </label>
      <ErrorText error={add.error} />
      <div className="row-end"><button className="btn pri small" disabled={add.isPending || !text.trim() || (!fixedJob && !name.trim())}>{remindOn ? "Add reminder" : "Add note"}</button></div>
    </form>
  );
}

/** Side tab: office notes about scheduling customers. Drivers never see these. */
export function SchedulingNotes() {
  const qc = useQueryClient();
  const [showDone, setShowDone] = useState(false);
  const notes = useQuery({ queryKey: ["scheduling-notes", showDone], queryFn: () => api.get<SchedulingNote[]>(`/scheduling-notes${showDone ? "?done=1" : ""}`) });
  const board = useQuery({ queryKey: ["board-today"], queryFn: () => api.get<{ pipeline: OfficeJob[]; scheduled: OfficeJob[] }>("/jobs/board"), staleTime: 300_000 });
  const jobs = [...(board.data?.pipeline ?? []), ...(board.data?.scheduled ?? []).filter((j) => j.stage === "scheduled")];
  const [search, setSearch] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["scheduling-notes"] });
  const done = useMutation({ mutationFn: (v: { id: string; done: boolean }) => api.patch(`/scheduling-notes/${v.id}`, { done: v.done }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/scheduling-notes/${id}`), onSuccess: refresh });
  const q = search.trim().toLowerCase();
  const list = (notes.data ?? []).filter((n) => !q || n.customerName.toLowerCase().includes(q) || n.text.toLowerCase().includes(q));

  return (
    <div>
      <div className="top">
        <div><h1>Scheduling notes</h1><div className="muted">Office notes about a customer. You'll see them when you drag that customer onto the calendar. Drivers never see these.</div></div>
      </div>
      <div className="sched-layout">
        <div className="card pad">
          <h2 style={{ marginTop: 0 }}>New note</h2>
          <AddSchedulingNote jobs={jobs} />
        </div>
        <div>
          <div className="row" style={{ marginBottom: 10, gap: 10 }}>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or note" style={{ maxWidth: 320 }} />
            <label className="checkbox small"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done (last 60 days)</label>
          </div>
          <ErrorText error={done.error || del.error} />
          <div className="card table-wrap">
            <table>
              <thead><tr><th>Customer</th><th>Note</th><th>By</th><th>Job</th><th>Done</th><th></th></tr></thead>
              <tbody>
                {list.map((n) => (
                  <tr key={n.id} style={{ opacity: n.doneAt ? 0.55 : 1 }}>
                    <td><b>{baseCustomerName(n.customerName)}</b>{n.customerName.includes("|") && <div className="muted small">{n.customerName.split("|")[1]!.trim()}</div>}</td>
                    <td style={{ maxWidth: 420 }}>{n.text}{n.remindOn && <div className="small" style={{ marginTop: 4 }}>⏰ Remind {fmtDay(n.remindOn, { weekday: "short", month: "short", day: "numeric" })}{n.remindedAt ? " · texted" : ""}</div>}</td>
                    <td className="small">{n.author}<div className="muted">{fmtDateTime(n.createdAt)}</div></td>
                    <td className="small">{n.jobStage === "pipeline" ? "Pipeline" : n.jobDate ? fmtDay(n.jobDate) : n.jobStage ?? <span className="muted">by name</span>}</td>
                    <td><label className="checkbox small"><input type="checkbox" checked={!!n.doneAt} onChange={(e) => done.mutate({ id: n.id, done: e.target.checked })} />{n.doneAt ? n.doneBy ?? "Done" : ""}</label></td>
                    <td><button className="link-btn small danger-text" onClick={() => confirm("Delete this note?") && del.mutate(n.id)}>Delete</button></td>
                  </tr>
                ))}
                {list.length === 0 && <tr><td colSpan={6} className="muted">{notes.isLoading ? "Loading…" : "No notes."}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Schedule page: reminders due today or earlier that aren't done yet. */
export function DueReminders() {
  const qc = useQueryClient();
  const due = useQuery({ queryKey: ["scheduling-notes", "due"], queryFn: () => api.get<SchedulingNote[]>("/scheduling-notes/due"), refetchInterval: 300_000 });
  const done = useMutation({
    mutationFn: (id: string) => api.patch(`/scheduling-notes/${id}`, { done: true }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["scheduling-notes"] }),
  });
  if (!due.data?.length) return null;
  return (
    <div className="reminder-banner">
      <b>⏰ {due.data.length} reminder{due.data.length === 1 ? "" : "s"} for today</b>
      {due.data.map((n) => (
        <div key={n.id} className="reminder-item">
          <div>
            <b>{baseCustomerName(n.customerName)}</b>{n.jobDate ? <span className="muted small"> · on the calendar {fmtDay(n.jobDate, { weekday: "short", month: "short", day: "numeric" })}</span> : null}
            <div>{n.text}</div>
          </div>
          <button className="btn small pri" disabled={done.isPending} onClick={() => done.mutate(n.id)}>✓ Done</button>
        </div>
      ))}
    </div>
  );
}

/** Schedule page: jobs that went back to the pipeline because the driver never sent them in (shown until "Got it"). */
export function MissedJobsAlert() {
  const qc = useQueryClient();
  const missed = useQuery({ queryKey: ["missed"], queryFn: () => api.get<{ id: string; customerName: string; missedDate: string; detail: string | null; notMineAt: string | null }[]>("/missed"), refetchInterval: 300_000 });
  const seen = useMutation({ mutationFn: () => api.post("/missed/seen"), onSuccess: () => qc.invalidateQueries({ queryKey: ["missed"] }) });
  if (!missed.data?.length) return null;
  return (
    <div className="reminder-banner missed-banner">
      <div className="row">
        <b>↩ {missed.data.length} job{missed.data.length === 1 ? " wasn't" : "s weren't"} sent in, so {missed.data.length === 1 ? "it's" : "they're"} back in the pipeline</b>
        <button className="btn small" disabled={seen.isPending} onClick={() => seen.mutate()}>Got it</button>
      </div>
      {missed.data.map((m) => (
        <div key={m.id} className="small" style={{ marginTop: 6 }}>
          <b>{baseCustomerName(m.customerName)}</b> · was scheduled {fmtDay(m.missedDate, { weekday: "short", month: "short", day: "numeric" })}{m.detail?.match(/\(([^)]+)\)/) ? ` with ${m.detail.match(/\(([^)]+)\)/)![1]}` : ""}{m.notMineAt ? " · driver says he didn't do it" : ""}
        </div>
      ))}
    </div>
  );
}

/** Schedule page: New/Used deliveries more than 50 road miles from their lot (shop builds don't count), until "Got it". */
export function FarDeliveriesAlert() {
  const qc = useQueryClient();
  const far = useQuery({
    queryKey: ["far-deliveries"],
    queryFn: () => api.get<{ id: string; customerName: string; stage: string; scheduledDate: string | null; miles: number; lot: string }[]>("/far-deliveries"),
    refetchInterval: 600_000,
  });
  const seen = useMutation({ mutationFn: (id: string) => api.post(`/far-deliveries/${id}/seen`), onSuccess: () => qc.invalidateQueries({ queryKey: ["far-deliveries"] }) });
  if (!far.data?.length) return null;
  return (
    <div className="reminder-banner far-banner">
      <b>📏 {far.data.length} deliver{far.data.length === 1 ? "y is" : "ies are"} over 50 miles from the lot</b>
      {far.data.map((f) => (
        <div key={f.id} className="reminder-item">
          <div>
            <b>{baseCustomerName(f.customerName)}</b> · <b>{f.miles} mi</b> from {f.lot || "the lot"}
            <span className="muted small"> · {f.stage === "scheduled" && f.scheduledDate ? `on the calendar ${fmtDay(f.scheduledDate, { weekday: "short", month: "short", day: "numeric" })}` : "in the pipeline"}</span>
          </div>
          <button className="btn small" disabled={seen.isPending} onClick={() => seen.mutate(f.id)}>Got it</button>
        </div>
      ))}
    </div>
  );
}

/** Works out road miles for New/Used deliveries in the background (a few each time the Schedule page opens). Shows nothing. */
export function useDeliveryMilesCheck() {
  useQuery({ queryKey: ["far-deliveries"], queryFn: () => api.get<unknown[]>("/far-deliveries"), refetchInterval: 600_000 });
}
