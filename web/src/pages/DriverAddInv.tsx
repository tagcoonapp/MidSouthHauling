import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { DriverJob, Me } from "../../../shared/domain";
import { api, ApiError } from "../api";
import { ErrorText } from "../components/bits";
import { DriverShell } from "./DriverHome";

const todayLocal = () => new Date().toLocaleDateString("en-CA");

/**
 * A driver adds an INV Haul that wasn't on their schedule. It lands on their own day as a normal job,
 * then they add photos and miles and submit it so it can be expensed.
 */
export function DriverAddInv({ me }: { me: Me }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const lots = useQuery({ queryKey: ["lots"], queryFn: () => api.get<string[]>("/lots"), staleTime: 300_000 });
  const [f, setF] = useState({ serial: "", fromLot: "", toLot: "", building: "", date: todayLocal(), notes: "" });
  const [dupe, setDupe] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setDupe(false); };

  const add = useMutation({
    mutationFn: (allowDuplicate: boolean) => api.post<DriverJob>("/jobs/driver-inv", { ...f, allowDuplicate }),
    onSuccess: (job) => {
      qc.invalidateQueries({ queryKey: ["my-schedule"] });
      navigate(`/job/${job.id}`, { replace: true });
    },
    onError: (e) => {
      const body = e instanceof ApiError ? e.body : {};
      if (typeof body.existingId === "string") { navigate(`/job/${body.existingId}`); return; }
      setDupe(!!body.duplicate);
    },
  });

  return (
    <DriverShell me={me}>
      <div className="card pad" style={{ margin: 14 }}>
        <h3 style={{ marginTop: 0 }}>🏚️ Add an INV Haul</h3>
        <p className="muted small" style={{ marginTop: -4 }}>For an inventory haul that wasn't on your schedule. Next you'll add photos and miles and submit it like any other job.</p>
        <form className="form" onSubmit={(e) => { e.preventDefault(); add.mutate(false); }}>
          <label>Serial #<input value={f.serial} onChange={set("serial")} autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="from the building tag" required autoFocus /></label>
          <div className="grid2">
            <label>Picked up at (lot)<input value={f.fromLot} onChange={set("fromLot")} list="inv-lot-list" placeholder="e.g. Albertville" required /></label>
            <label>Took it to (lot)<input value={f.toLot} onChange={set("toLot")} list="inv-lot-list" placeholder="e.g. Glencoe" required /></label>
            <label>Date<input type="date" value={f.date} max={todayLocal()} onChange={set("date")} required /></label>
            <label>Building <span className="muted small">optional</span><input value={f.building} onChange={set("building")} placeholder="12x24 Side Lofted" /></label>
          </div>
          <datalist id="inv-lot-list">{(lots.data ?? []).map((l) => <option key={l} value={l} />)}</datalist>
          <label>Notes <span className="muted small">optional</span><textarea rows={2} value={f.notes} onChange={set("notes")} placeholder="Who asked for it, anything the office should know" /></label>
          <ErrorText error={add.error} />
          <button className="btn pri big-btn" disabled={add.isPending}>{add.isPending ? "Adding…" : "Add INV Haul"}</button>
          {dupe && <button type="button" className="btn big-btn" onClick={() => add.mutate(true)}>It's a different haul: add it anyway</button>}
          <button type="button" className="btn big-btn" onClick={() => navigate(-1)}>Cancel</button>
        </form>
      </div>
    </DriverShell>
  );
}
