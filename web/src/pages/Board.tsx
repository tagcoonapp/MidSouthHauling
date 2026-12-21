import { Fragment, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { CashToConfirm } from "../components/CashCollections";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CALL_STATUSES, JOB_TYPES, type JobType, type Me, type OfficeJob, type TeamMember } from "../../../shared/domain";
import { api } from "../api";
import { CallPill, ErrorText, JobTypePill, Modal } from "../components/bits";
import { JobDrawer } from "./JobDrawer";
import { JobMap } from "../components/JobMap";
import { CALL_STATUS_LABELS, mileageFeeCents, baseCustomerName, daysOnUs, isShopBuildLot, lotFromName, mapCategory, schedulingNotesFor, type CalendarNote, type CallStatus, type Lot, type SchedulingNote } from "../../../shared/domain";
import { DueReminders, MissedJobsAlert, useDeliveryMilesCheck, NotesWarning, useSchedulingNotes } from "./SchedulingNotes";
import { legFor, planMiles, roadMiles, suggestCandidates, suggestDay, type DistFn, type Leg, type Pt, type SuggestPriority } from "../../../shared/route";
import { useRoadDist } from "../roadDist";
import { centroid, useWeather, WeatherBadge, type WeatherArea } from "../weather";
import { MAP_COLORS, type RouteStop } from "../components/JobMap";
import { copyImportInstructions } from "./Import";
import { Link, useNavigate } from "react-router-dom";
import { useInquiries } from "./PrivateMoves";
import { addDays, fmtDateTime, fmtDay, jobTypeLabel, mapsUrl, money, weekStart, addressLine } from "../util";

interface BoardData {
  today: string;
  from: string;
  to: string;
  pipeline: OfficeJob[];
  scheduled: OfficeJob[];
  notes: CalendarNote[];
}

/** One slot in a day: a job or a note. Both share the day's order. */
type DayItem = { kind: "job"; id: string; sortOrder: number; job: OfficeJob } | { kind: "note"; id: string; sortOrder: number; note: CalendarNote };

export function useTeam(enabled = true) {
  return useQuery({ queryKey: ["team"], queryFn: () => api.get<TeamMember[]>("/team"), enabled, staleTime: 60_000 });
}

export function Board({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [anchor, setAnchor] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [assign, setAssign] = useState<{ job: OfficeJob; date: string; sortOrder?: number; renumber?: () => void } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [menu, setMenu] = useState<{ job: OfficeJob; x: number; y: number } | null>(null);
  const [search, setSearch] = useState("");
  // Phones: calendar and map first; the pipeline folds into a bar at the bottom.
  const [pipeOpen, setPipeOpen] = useState(false);
  const [alreadyOn, setAlreadyOn] = useState<{ job: OfficeJob; others: OfficeJob[]; go: () => void } | null>(null);
  const suppressClick = useRef(false); // set right after a pointer drag so it doesn't also open the job
  // Pipeline job-type filter (remembered on this computer).
  const [typeFilter, setTypeFilter] = useState<JobType | "">(() => { try { return (localStorage.getItem("pipeType") as JobType) || ""; } catch { return ""; } });
  const pickType = (t: JobType | "") => { setTypeFilter(t); try { localStorage.setItem("pipeType", t); } catch { /* private mode */ } };
  const [flash, setFlash] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ day: string; index: number } | null>(null);
  const [driverFilter, setDriverFilter] = useState<string>(() => { try { return localStorage.getItem("driverFilter") ?? ""; } catch { return ""; } });
  const pickDriverFilter = (id: string) => { setDriverFilter(id); try { localStorage.setItem("driverFilter", id); } catch { /* private mode */ } };
  // Day the dragged card came from: only drags within the same day reorder; anything else goes to the end (order placed).
  const dragFromDay = useRef<string | null>(null);
  const [mapBig, setMapBig] = useState(() => { try { return localStorage.getItem("mapBig") === "1"; } catch { return false; } });
  const toggleMap = () => setMapBig((v) => { try { localStorage.setItem("mapBig", v ? "0" : "1"); } catch { /* private mode */ } return !v; });
  const navigate = useNavigate();

  const first = useQuery({ queryKey: ["board-today"], queryFn: () => api.get<BoardData>("/jobs/board"), staleTime: 300_000 });
  const from = anchor ?? (first.data ? weekStart(first.data.today) : null);
  const to = from ? addDays(from, 6) : null;
  const board = useQuery({
    queryKey: ["board", from],
    queryFn: () => api.get<BoardData>(`/jobs/board?from=${from}&to=${to}`),
    enabled: !!from,
    refetchInterval: 60_000,
  });
  const daysOff = useQuery({
    queryKey: ["days-off", from],
    queryFn: () => api.get<{ date: string; note: string }[]>(`/days-off?from=${from}&to=${to}`),
    enabled: !!from,
  });
  const offNote = (d: string) => daysOff.data?.find((x) => x.date === d);
  const setDayOff = useMutation({
    mutationFn: (v: { date: string; note: string | null }) => (v.note === null ? api.del(`/days-off/${v.date}`) : api.put(`/days-off/${v.date}`, { note: v.note })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["days-off"] }),
  });
  const team = useTeam();
  const inquiries = useInquiries(canEditEarly(me));
  const newInquiries = (inquiries.data ?? []).filter((i) => i.status === "new");
  const searchable = useQuery({
    queryKey: ["searchable"],
    queryFn: () => api.get<OfficeJob[]>("/jobs/searchable"),
    // Also used to warn when a pipeline job is already on the calendar in another week.
    enabled: canEditEarly(me),
    staleTime: 60_000,
  });
  const lots = useQuery({ queryKey: ["lots-map"], queryFn: () => api.get<Lot[]>("/lots/map"), staleTime: 3_600_000 });
  const drivers = (team.data ?? []).filter((u) => u.role === "driver" && u.active);
  const activeFilter = driverFilter && drivers.some((d) => d.id === driverFilter) ? driverFilter : "";
  useDeliveryMilesCheck();
  const canEdit = me.permissions.editSchedule;
  const schedNotes = useSchedulingNotes(canEdit).data ?? [];
  const notesOf = (j: OfficeJob) => schedulingNotesFor(schedNotes, j);
  // Notes of the job being dragged, shown at the top while dragging; and a confirm when moving a scheduled job with notes.
  const [dragNotes, setDragNotes] = useState<{ name: string; notes: SchedulingNote[] } | null>(null);
  const [suggestFor, setSuggestFor] = useState<string | null>(null);
  const [dayMenu, setDayMenu] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });
  const [mapDay, setMapDay] = useState<string | null>(null);
  const [fuelFor, setFuelFor] = useState<string | null>(null);
  useEffect(() => {
    if (!dayMenu) return;
    const close = () => setDayMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [dayMenu]);
  const [confirmMove, setConfirmMove] = useState<{ job: OfficeJob; date: string; go: () => void } | null>(null);

  const noteMove = useMutation({
    mutationFn: (v: { id: string; body: Record<string, unknown> }) => api.patch<CalendarNote>(`/notes/${v.id}`, v.body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["board"] }),
    onError: setErr,
  });
  const [noteEdit, setNoteEdit] = useState<{ note?: CalendarNote; date: string } | null>(null);
  // Weather: for each day, the area each driver works in (middle of their jobs), or home / the drivers' area if none.
  const wxAreas = useMemo(() => {
    const out: Record<string, WeatherArea[]> = {};
    const sched = board.data?.scheduled ?? [];
    const teamList = (team.data ?? []).filter((u) => u.role === "driver" && u.active);
    const homes = teamList.filter((u) => u.homeLat != null && u.homeLng != null).map((u) => ({ lat: u.homeLat!, lng: u.homeLng! }));
    const base = centroid(homes) ?? { lat: 34.0, lng: -86.0 };
    if (!from) return out;
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i);
      const list: WeatherArea[] = [];
      for (const u of teamList) {
        if (driverFilter && u.id !== driverFilter) continue;
        const pts = sched.filter((j) => j.scheduledDate === d && (j.driverId === u.id || j.helperDriverId === u.id) && j.lat !== null && j.lng !== null).map((j) => ({ lat: j.lat!, lng: j.lng! }));
        const c = centroid(pts);
        if (c) list.push({ ...c, label: u.name, color: u.color });
      }
      if (!list.length) {
        const f = driverFilter ? teamList.find((u) => u.id === driverFilter) : null;
        list.push(f?.homeLat != null && f.homeLng != null ? { lat: f.homeLat, lng: f.homeLng, label: `${f.name}'s area` } : { ...base, label: "Our area" });
      }
      // One icon per distinct area (two drivers working the same area share it).
      out[d] = [...new Map(list.map((a) => [`${a.lat.toFixed(1)},${a.lng.toFixed(1)}`, a])).values()].slice(0, 3);
    }
    return out;
  }, [board.data, team.data, from, driverFilter]);
  const wx = useWeather(Object.values(wxAreas).flat());

  const move = useMutation({
    mutationFn: (v: { id: string; body: Record<string, unknown> }) => api.patch<OfficeJob>(`/jobs/${v.id}`, v.body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["board"] }); qc.invalidateQueries({ queryKey: ["searchable"] }); },
    onError: setErr,
  });

  if (!board.data || !from) return <div className="muted">Loading…</div>;
  const { pipeline: pipelineRaw, scheduled, today } = board.data;
  // INV Hauls never sit in the pipeline; they go straight on the calendar.
  const allPipeline = pipelineRaw.filter((j) => j.jobType !== "inv_haul");
  const missingNs = [...allPipeline, ...scheduled].filter((j) => j.missingFromNetsuiteAt && j.stage !== "submitted" && j.stage !== "approved");
  // Shop builds = Shop Build jobs plus anything coming from the Toccoa, South Fulton or Mize shop lots.
  const filterType = (j: OfficeJob): JobType =>
    j.jobType !== "repo" && j.jobType !== "attempted_repo" && isShopBuildLot(lotFromName(j.customerName)) ? "shop_build" : j.jobType;
  const typeCounts = new Map<JobType, number>();
  for (const j of allPipeline) typeCounts.set(filterType(j), (typeCounts.get(filterType(j)) ?? 0) + 1);
  const activeType = typeFilter && typeCounts.has(typeFilter) ? typeFilter : "";
  const byType = activeType ? allPipeline.filter((j) => filterType(j) === activeType) : allPipeline;
  const pipeline = search.trim()
    ? byType.filter((j) => matchesSearch(j, search)).sort((a, b) => searchRank(b, search) - searchRank(a, search))
    : byType;
  // Calendar (any week) and recently finished jobs that match the same search.
  const calHits = search.trim().length >= 2
    ? (searchable.data ?? []).filter((j) => matchesSearch(j, search))
        .sort((a, b) => searchRank(b, search) - searchRank(a, search) || (a.stage === "scheduled" ? 0 : 1) - (b.stage === "scheduled" ? 0 : 1) || (b.scheduledDate ?? "").localeCompare(a.scheduledDate ?? ""))
    : [];
  /** Open a job from the search and show its week on the calendar. */
  const openHit = (j: OfficeJob) => {
    if (j.scheduledDate) { setAnchor(weekStart(j.scheduledDate)); setFlash(j.id); setTimeout(() => setFlash(null), 2500); }
    setOpenId(j.id);
  };
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const notes = board.data.notes ?? [];
  /** Each driver's jobs that day in calendar order, with the route home → stops → home. Respects the driver filter. */
  const routesFor = (d: string) => {
    const dayJobs = scheduled.filter((j) => j.scheduledDate === d && j.driverId);
    const byDriver = new Map<string, OfficeJob[]>();
    for (const j of dayJobs) for (const id of [j.driverId!, j.helperDriverId].filter((x): x is string => !!x)) {
      if (!activeFilter || id === activeFilter) byDriver.set(id, [...(byDriver.get(id) ?? []), j]);
    }
    return [...byDriver.entries()].map(([driverId, js]) => {
      const sorted = [...js].sort((a, b) => a.sortOrder - b.sortOrder);
      const driver = (team.data ?? []).find((u) => u.id === driverId);
      const home = driver?.homeLat != null && driver.homeLng != null ? { lat: driver.homeLat, lng: driver.homeLng } : null;
      const rawLegs = sorted.map((j) => legFor(j, lots.data ?? [])).filter((l): l is Leg => !!l);
      // Fill in each repo's drop lot for this day's order (the lot that fits the next stop best).
      const legs = rawLegs.length ? planMiles(home ?? rawLegs[0]!.from, rawLegs).legs : rawLegs;
      // Stops in driving order: home, then each job's pickup and drop (numbered by job), then home again.
      const stops: RouteStop[] = [];
      if (home) stops.push({ pt: home, kind: "home", label: `Leave home${driver?.homeAddress ? ` (${driver.homeAddress})` : ""}` });
      legs.forEach((l, i) => {
        const n = i + 1;
        const name = baseCustomerName(l.job.customerName);
        const two = l.from.lat !== l.to.lat || l.from.lng !== l.to.lng;
        const isRepo = l.job.jobType === "repo";
        const color = MAP_COLORS[mapCategory(l.job.jobType, l.job.customerName)];
        if (!two) stops.push({ pt: l.from, kind: "customer", n, jobId: l.job.id, label: name, color });
        else if (isRepo) {
          stops.push({ pt: l.from, kind: "customer", n, jobId: l.job.id, label: `Pick up the building at ${name}`, color });
          stops.push({ pt: l.to, kind: "lot", n, jobId: l.job.id, label: `Drop it at ${l.toLabel}` });
        } else {
          stops.push({ pt: l.from, kind: "lot", n, jobId: l.job.id, label: `Pick up ${name}'s building at ${l.fromLabel}` });
          stops.push({ pt: l.to, kind: "customer", n, jobId: l.job.id, label: `Deliver to ${name}`, color });
        }
      });
      if (home) stops.push({ pt: home, kind: "home", label: "Back home" });
      const pts = stops.map((x) => x.pt);
      const miles = home ? planMiles(home, legs).miles : pts.slice(1).reduce((t, p, i) => t + roadMiles(pts[i]!, p), 0);
      return { driverId, name: driver?.name ?? sorted[0]!.driverName ?? "Driver", color: driver?.color ?? sorted[0]!.driverColor ?? "#667085", home, jobs: sorted, legs, points: pts, stops, miles };
    });
  };
  const itemsFor = (d: string, filtered: boolean): DayItem[] =>
    [
      ...scheduled.filter((j) => j.scheduledDate === d && (!filtered || !activeFilter || j.driverId === activeFilter || j.helperDriverId === activeFilter)).map((j) => ({ kind: "job" as const, id: j.id, sortOrder: j.sortOrder, job: j })),
      ...notes.filter((n) => n.date === d && (!filtered || !activeFilter || n.driverId === activeFilter || n.driverId === null)).map((n) => ({ kind: "note" as const, id: n.id, sortOrder: n.sortOrder, note: n })),
    ].sort((a, b) => a.sortOrder - b.sortOrder || (a.kind === b.kind ? 0 : a.kind === "job" ? -1 : 1));
  /** Turn a drop position in the (maybe driver-filtered) visible list into a position in the full day. */
  function fullIndex(d: string, visibleIndex: number | undefined, movingId: string): number {
    const full = itemsFor(d, false).filter((x) => x.id !== movingId);
    if (visibleIndex === undefined) return full.length;
    const visible = itemsFor(d, true).filter((x) => x.id !== movingId);
    if (visibleIndex >= visible.length) {
      const last = visible[visible.length - 1];
      return last ? full.findIndex((x) => x.id === last.id) + 1 : full.length;
    }
    return full.findIndex((x) => x.id === visible[visibleIndex]!.id);
  }
  /** Renumber a day 10, 20, 30… with `moving` at `at`; returns the moving item's order and saves the others that changed. */
  function renumberDay(d: string, movingId: string, at: number) {
    const full = itemsFor(d, false).filter((x) => x.id !== movingId);
    const pos = Math.max(0, Math.min(at, full.length));
    const changes = [...full.slice(0, pos), null, ...full.slice(pos)]
      .map((x, i) => ({ x, order: (i + 1) * 10 }))
      .filter((r): r is { x: DayItem; order: number } => r.x !== null && r.x.sortOrder !== r.order);
    return {
      myOrder: (pos + 1) * 10,
      save: () => {
        for (const { x, order } of changes) {
          if (x.kind === "job") move.mutate({ id: x.id, body: { sortOrder: order } });
          else noteMove.mutate({ id: x.id, body: { sortOrder: order } });
        }
      },
    };
  }
  const all = [...pipeline, ...scheduled];

  function onDragStart(e: DragEvent, job: OfficeJob) {
    if (job.stage === "pipeline") dragFromDay.current = null;
    e.dataTransfer.setData("text/job-id", job.id);
    e.dataTransfer.effectAllowed = "move";
    const n = notesOf(job);
    // Show the note a moment later: changing the page during the instant a drag starts can cancel it in Chrome.
    setTimeout(() => setDragNotes(n.length ? { name: job.customerName, notes: n } : null), 0);
  }

  /**
   * Pipeline cards use their own pointer drag (like the map pins) instead of the browser's drag-and-drop, so it works
   * the same in every browser, with a mouse, trackpad or touchscreen. A label follows the pointer; letting go over a
   * day schedules the job there.
   */
  function startPipeDrag(e: React.PointerEvent, job: OfficeJob) {
    if (!canEdit || e.button !== 0 || (e.target as HTMLElement).closest("a,button,input,select,textarea")) return;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost: HTMLDivElement | null = null;
    let target: string | null = null;
    const targetAt = (x: number, y: number) => {
      if (ghost) ghost.style.display = "none";
      const t = (document.elementFromPoint(x, y)?.closest("[data-drop]") as HTMLElement | null)?.dataset.drop ?? null;
      if (ghost) ghost.style.display = "";
      return t;
    };
    const move = (ev: PointerEvent) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!ghost) {
        ghost = document.createElement("div");
        ghost.className = "pin-ghost";
        ghost.textContent = job.customerName;
        ghost.style.borderLeftColor = "var(--pri)";
        document.body.appendChild(ghost);
        document.body.classList.add("pointer-dragging");
        const n = notesOf(job);
        setDragNotes(n.length ? { name: job.customerName, notes: n } : null);
      }
      ev.preventDefault();
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY + 8}px`;
      const t = targetAt(ev.clientX, ev.clientY);
      if (t !== target) { target = t; setDropTarget(t && t !== "pipeline" ? t : null); }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.body.classList.remove("pointer-dragging");
      if (!ghost) return;
      const t = targetAt(ev.clientX, ev.clientY);
      ghost.remove();
      setDropTarget(null);
      setDragNotes(null);
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 50);
      if (t && t !== "pipeline") placeJob(job.id, t);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  function dropOn(e: DragEvent, target: string) {
    e.preventDefault();
    placeJob(e.dataTransfer.getData("text/job-id"), target);
  }
  /** Drop a job on "pipeline" or a day (YYYY-MM-DD). Used by card drags and map-pin drags. */
  /** Drop a job on "pipeline" or a day (YYYY-MM-DD), optionally at a position in that day (default: last). */
  function placeJob(id: string, target: string, index?: number) {
    setDragNotes(null);
    setDropTarget(null);
    setDropAt(null);
    const job = all.find((j) => j.id === id);
    if (!job || !canEdit) return;
    const off = target !== "pipeline" ? offNote(target) : undefined;
    if (off && job.scheduledDate !== target && !confirm(`${fmtDay(target)} is turned off${off.note ? ` (${off.note})` : ""}. Schedule ${job.customerName} that day anyway?`)) return;
    setErr(null);
    if (target === "pipeline") {
      if (job.jobType === "inv_haul") { setErr(new Error("INV Hauls don't go in the pipeline. Move it to another day or delete it.")); return; }
      if (job.stage === "scheduled") move.mutate({ id, body: { scheduledDate: null } });
      return;
    }
    if (job.stage === "submitted" || job.stage === "approved") { setErr(new Error("Finished jobs can't be moved.")); return; }
    // New order for that day (jobs and notes) with this job at the drop position; renumber 10, 20, 30…
    const { myOrder, save: renumber } = renumberDay(target, id, fullIndex(target, index, id));
    // Already on the calendar: keep its driver. From the pipeline (or map): always pick a driver.
    if (job.stage === "scheduled" && job.driverId) {
      const go = () => {
        move.mutate({ id, body: job.scheduledDate === target ? { sortOrder: myOrder } : { scheduledDate: target, sortOrder: myOrder } });
        renumber();
      };
      // Moving to another day: make sure the scheduler sees this customer's notes first.
      if (job.scheduledDate !== target && notesOf(job).length) setConfirmMove({ job, date: target, go });
      else go();
    } else {
      const openAssign = () => setAssign({ job, date: target, sortOrder: myOrder, renumber });
      // Same building or customer already on the calendar (any week)? Say where before scheduling it twice.
      const dup = alreadyScheduled(job);
      if (dup.length) setAlreadyOn({ job, others: dup, go: openAssign });
      else openAssign();
    }
  }
  /** Scheduled jobs (any week) that look like the same job: same serial, or same customer and lot. */
  function alreadyScheduled(job: OfficeJob): OfficeJob[] {
    const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const sk = key(job.serial);
    const nm = (j: OfficeJob) => `${baseCustomerName(j.customerName).toLowerCase().replace(/[^a-z]/g, "")}|${lotFromName(j.customerName).toLowerCase().replace(/[^a-z]/g, "")}`;
    const pool = new Map<string, OfficeJob>();
    for (const j of [...(searchable.data ?? []), ...scheduled]) if (j.stage === "scheduled") pool.set(j.id, j);
    return [...pool.values()].filter((j) => j.id !== job.id && ((sk && key(j.serial) === sk) || (!sk || !key(j.serial)) && nm(j) === nm(job)));
  }

  function placeNote(id: string, target: string, index?: number) {
    setDropTarget(null);
    setDropAt(null);
    if (target === "pipeline") return; // notes live on the calendar only
    const note = notes.find((n) => n.id === id);
    if (!note) return;
    const { myOrder, save } = renumberDay(target, id, fullIndex(target, index, id));
    noteMove.mutate({ id, body: note.date === target ? { sortOrder: myOrder } : { date: target, sortOrder: myOrder } });
    save();
  }
  /** Where in a day's list the pointer is: before the first card whose middle is below it. */
  function indexAt(dayEl: HTMLElement, clientY: number): number {
    const cards = [...dayEl.querySelectorAll<HTMLElement>(".ev[data-id]")].filter((c) => !c.classList.contains("dragging"));
    const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return clientY < r.top + r.height / 2; });
    return i === -1 ? cards.length : i;
  }
  const dropProps = (target: string) =>
    canEdit
      ? {
          onDragOver: (e: DragEvent) => {
            e.preventDefault();
            setDropTarget(target);
            if (target !== "pipeline" && dragFromDay.current === target) {
              const index = indexAt(e.currentTarget as HTMLElement, e.clientY);
              setDropAt((d) => (d && d.day === target && d.index === index ? d : { day: target, index }));
            }
          },
          onDragLeave: (e: DragEvent) => {
            if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
            setDropTarget((t) => (t === target ? null : t));
            setDropAt((d) => (d?.day === target ? null : d));
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            const reorder = target !== "pipeline" && dragFromDay.current === target;
            const at = reorder ? indexAt(e.currentTarget as HTMLElement, e.clientY) : undefined;
            dragFromDay.current = null;
            const noteId = e.dataTransfer.getData("text/note-id");
            if (noteId) { placeNote(noteId, target, at); return; }
            placeJob(e.dataTransfer.getData("text/job-id"), target, at);
          },
        }
      : {};

  return (
    <div className="board-page">
      <div className="top">
        <div>
          <h1>Week of {fmtDay(from, { month: "short", day: "numeric" })}</h1>
          <div className="muted">Drag jobs from the pipeline onto a day. Click a job for details, calls and photos.</div>
        </div>
        <div className="row-wrap">
          <button className="btn" onClick={() => setAnchor(addDays(from, -7))}>‹ Prev</button>
          <button className="btn" onClick={() => setAnchor(weekStart(today))}>This week</button>
          <button className="btn" onClick={() => setAnchor(addDays(from, 7))}>Next ›</button>
        </div>
      </div>
      <div className="legend">
        <b>Drivers:</b>
        <button className={`driver-filter${!activeFilter ? " on" : ""}`} onClick={() => pickDriverFilter("")}>All</button>
        {drivers.map((d) => (
          <button key={d.id} className={`driver-filter${activeFilter === d.id ? " on" : ""}`} style={{ ["--c" as string]: d.color }} onClick={() => pickDriverFilter(activeFilter === d.id ? "" : d.id)} title={`Show only ${d.name}'s jobs on the calendar`}>
            <i className="dot" style={{ background: d.color }} /> {d.name}
          </button>
        ))}
        {drivers.length === 0 && <span>No drivers yet{me.permissions.manageTeam ? " (add them on the Team page)" : ""}</span>}
        <span className="board-legend-calls row-wrap" style={{ gap: 8 }}>
          <b style={{ marginLeft: 10 }}>Calls:</b>
          {CALL_STATUSES.map((s) => <CallPill key={s} status={s} />)}
        </span>
      </div>
      {canEdit && <MissedJobsAlert />}
      {canEdit && <DueReminders />}
      <CashToConfirm me={me} />
      {newInquiries.length > 0 && (
        <div className="inq-banner">
          <div className="row">
            <b>📬 {newInquiries.length} new private move request{newInquiries.length === 1 ? "" : "s"} from midsouthsheds.com</b>
            <Link className="btn small pri" to="/moves">Quote {newInquiries.length === 1 ? "it" : "them"} →</Link>
          </div>
          <div className="inq-banner-list">
            {newInquiries.slice(0, 4).map((i) => (
              <Link key={i.id} to="/moves" className="inq-chip">
                {i.photos[0] && <img src={i.photos[0]} alt="" />}
                <span><b>{i.name}</b><span className="muted small">{[i.width && i.length ? `${i.width}x${i.length}` : "", i.pickupAddress.split(",").slice(-2, -1)[0]?.trim() || ""].filter(Boolean).join(" · ")} · {fmtDateTime(i.createdAt)}</span></span>
              </Link>
            ))}
            {newInquiries.length > 4 && <Link to="/moves" className="muted small">+{newInquiries.length - 4} more</Link>}
          </div>
        </div>
      )}
      {missingNs.length > 0 && (
        <details className="ns-banner">
          <summary>⚠️ <b>{missingNs.length} job{missingNs.length === 1 ? " isn't" : "s aren't"} in NetSuite's In Progress list anymore.</b> Check whether they were cancelled or finished. <span className="muted">Show</span></summary>
          <div className="ns-list">
            {missingNs.map((j) => (
              <button key={j.id} className="pill cs-attempted" onClick={() => setOpenId(j.id)}>{j.customerName}{j.scheduledDate ? ` · ${fmtDay(j.scheduledDate, { month: "numeric", day: "numeric" })}` : " · pipeline"}</button>
            ))}
          </div>
        </details>
      )}
      <ErrorText error={err} />

      <div className={`board${pipeOpen ? " pipe-open" : ""}`}>
        <button className="pipe-toggle" onClick={() => setPipeOpen((v) => !v)} aria-expanded={pipeOpen}>
          <span>📋 Pipeline <b>({allPipeline.length})</b></span><span>{pipeOpen ? "Hide ▴" : "Show ▾"}</span>
        </button>
        <section className={`pipe${dropTarget === "pipeline" ? " drop" : ""}`} {...dropProps("pipeline")}>
          <div className="row" style={{ marginBottom: 10 }}>
            <h2>Pipeline <span className="muted">({search.trim() || activeType ? `${pipeline.length} of ${allPipeline.length}` : allPipeline.length})</span></h2>
            {canEdit && (
              <div className="row-wrap" style={{ gap: 6 }}>
                <button
                  className="btn small pri"
                  title="Copies the instructions for Claude in Chrome and opens the import page"
                  onClick={async () => { await copyImportInstructions().catch(() => {}); navigate("/import"); }}
                >
                  ⬇ Import from NetSuite
                </button>
                <button className="btn small" onClick={() => setAdding(true)}>＋ Add job</button>
              </div>
            )}
          </div>
          <div className="pipe-tools">
            <select className={`type-select${activeType ? ` jt-${activeType}` : ""}`} value={activeType} onChange={(e) => pickType(e.target.value as JobType | "")} aria-label="Filter the pipeline by job type">
              <option value="">All jobs ({allPipeline.length})</option>
              {JOB_TYPES.filter((t) => typeCounts.has(t)).map((t) => <option key={t} value={t}>{jobTypeLabel(t)} ({typeCounts.get(t)})</option>)}
            </select>
          </div>
          <div className="pipe-search">
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { const first = [...calHits, ...pipeline].sort((a, b) => searchRank(b, search) - searchRank(a, search))[0]; if (first && search.trim()) openHit(first); } }}
              placeholder="Search pipeline + calendar: name, phone (last 4), serial, lot" aria-label="Search the pipeline and calendar" />
          </div>
          {search.trim().length >= 2 && (
            <div className="search-cal">
              <div className="muted small search-head">On the calendar {searchable.isLoading ? "(searching…)" : `(${calHits.length})`}</div>
              {calHits.slice(0, 8).map((j) => (
                <button key={j.id} className={`search-hit${searchRank(j, search) === 3 ? " phone-hit" : ""}`} onClick={() => openHit(j)}>
                  <span className="row">
                    <b>{j.customerName}</b>
                    <JobTypePill type={j.jobType} />
                  </span>
                  <span className="small muted">
                    <i className="dot" style={{ background: j.driverColor ?? "#999" }} /> {j.scheduledDate ? fmtDay(j.scheduledDate, { weekday: "short", month: "short", day: "numeric" }) : ""}{j.driverName ? ` · ${j.driverName}` : ""}
                    {" · "}{j.stage === "scheduled" ? CALL_STATUS_LABELS[j.callStatus] : "Submitted"}
                    {j.phone ? ` · ${j.phone}` : ""}
                  </span>
                </button>
              ))}
              {calHits.length > 8 && <div className="muted small">…and {calHits.length - 8} more. Type more to narrow it down.</div>}
              {!searchable.isLoading && calHits.length === 0 && <div className="muted small">Nothing on the calendar matches.</div>}
              <div className="muted small search-head" style={{ marginTop: 8 }}>Pipeline ({pipeline.length})</div>
            </div>
          )}
          {pipeline.length === 0 && <div className="muted small">{search.trim() ? "No jobs match that search." : "No jobs waiting. New jobs land here."}</div>}
          {pipeline.map((j) => (
            <div key={j.id} className={`card pc${search.trim() && searchRank(j, search) === 3 ? " phone-hit" : ""}`} onPointerDown={(e) => startPipeDrag(e, j)} onClick={() => { if (!suppressClick.current) setOpenId(j.id); }}
              onContextMenu={(e) => { if (!canEdit) return; e.preventDefault(); setMenu({ job: j, x: e.clientX, y: e.clientY }); }}>
              <div className="row"><b>{j.customerName}{notesOf(j).length > 0 && <span className="sched-badge" title={notesOf(j).map((n) => n.text).join("\n")}>🗒</span>}</b><JobTypePill type={j.jobType} /></div>
              {j.missingFromNetsuiteAt && <div className="ns-tag">⚠️ Not in NetSuite</div>}
              {search.trim() && searchRank(j, search) === 3 && <div className="small"><b>📞 {j.phone}</b></div>}
              {(j.deliveryMiles ?? 0) > 50 && (j.mileageFeeOff
                ? <div className="far-tag off" title="Mileage fee removed">📏 {j.deliveryMiles} mi · fee removed</div>
                : <div className="far-tag" title="$4.50 a mile over 50 road miles from the lot">📏 {j.deliveryMiles} mi · fee {money(mileageFeeCents(j.deliveryMiles))}</div>)}
              {j.missedDate && <div className="missed-tag" title="It was on the calendar but the driver never submitted it">↩ Missed {fmtDay(j.missedDate, { month: "numeric", day: "numeric" })}{j.photos.length ? ` · ${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} uploaded` : ""}</div>}
              <div className="muted">{[j.city, j.building].filter(Boolean).join(" · ")}</div>
              <div className="row" style={{ marginTop: 6 }}>
                <span className="muted small">{j.serial ? `SN ${j.serial}` : ""}</span>
                {j.balanceCents !== null && (j.balanceCents ? <b className="owes">Owes {money(j.balanceCents)}</b> : j.jobType !== "repo" && j.jobType !== "attempted_repo" ? <b className="paid">Paid</b> : null)}
              </div>
              <div className="row" style={{ marginTop: 6 }}>
                <CallPill status={j.callStatus} attempts={j.callAttempts} />
                <DaysBadge job={j} />
              </div>
            </div>
          ))}
        </section>

        <div className={`right-col${mapBig ? " map-big" : ""}`}>
        <div className="cal">
          {days.map((d) => {
            const items = itemsFor(d, true);
            const jobCount = items.filter((x) => x.kind === "job").length;
            const off = offNote(d);
            return (
              <section key={d} data-drop={d} className={`day${off ? " off" : ""}${d === today ? " today" : ""}${d < today ? " past" : ""}${dropTarget === d ? " drop" : ""}${mapDay === d ? " map-on" : ""}`} {...dropProps(d)}>
                <h3 style={{ position: "relative" }}>
                  {dayMenu === d && (
                    <div className="day-menu" role="menu" style={{ left: menuPos.x, top: menuPos.y }} onMouseDown={(e) => e.stopPropagation()}>
                      <button role="menuitem" disabled={!canEdit || d < today} onClick={() => { setDayMenu(null); setSuggestFor(d); }}>✨ Suggest schedule</button>
                      <button role="menuitem" disabled={!canEdit || !routesFor(d).some((r) => r.jobs.length > 1)} onClick={() => { setDayMenu(null); setFuelFor(d); }}>⛽ Fuel-efficient order</button>
                      <button role="menuitem" onClick={() => { setDayMenu(null); setMapDay(mapDay === d ? null : d); }}>{mapDay === d ? "🗺 Hide from map" : "🗺 Show on map"}</button>
                      {canEdit && <button role="menuitem" onClick={() => { setDayMenu(null); setNoteEdit({ date: d }); }}>📝 Add note</button>}
                      {canEdit && (off
                        ? <>
                            <button role="menuitem" onClick={() => { setDayMenu(null); const n = prompt("Note for this day off:", off.note); if (n !== null) setDayOff.mutate({ date: d, note: n }); }}>✏️ Change day-off note</button>
                            <button role="menuitem" onClick={() => { setDayMenu(null); setDayOff.mutate({ date: d, note: null }); }}>✅ Turn hauling back on</button>
                          </>
                        : <button role="menuitem" onClick={() => { setDayMenu(null); const n = prompt(`Turn off ${fmtDay(d)} for hauling. Note (like "Christmas"):`, ""); if (n !== null) setDayOff.mutate({ date: d, note: n }); }}>🚫 Turn off this day</button>)}
                    </div>
                  )}
                  <span className="day-title">
                    {fmtDay(d, { weekday: "short", day: "numeric" }).toUpperCase()}
                    <span className="day-wx"><WeatherBadge data={wx.data} areas={wxAreas[d] ?? []} date={d} /></span>
                  </span>
                  <span className="row" style={{ gap: 3, flex: "none" }}>
                    {jobCount}
                    <button className="day-menu-btn" aria-label={`Options for ${fmtDay(d)}`} title="Day options" onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenuPos({ x: Math.min(r.right, window.innerWidth - 8), y: r.bottom + 4 }); setDayMenu(dayMenu === d ? null : d); }}>⋯</button>
                  </span>
                </h3>
                {off && <div className="day-off-note">🚫 {off.note || "No hauling"}</div>}
                {items.map((it, i) => (
                  <Fragment key={it.id}>
                    {dropAt?.day === d && dropAt.index === i && <div className="drop-line" />}
                    {it.kind === "note" ? (
                      <div
                        data-id={it.id}
                        className="ev note-ev"
                        style={{ borderLeftColor: it.note.driverColor ?? "#98a2b3" }}
                        draggable={canEdit}
                        onDragStart={(e) => { e.dataTransfer.setData("text/note-id", it.id); e.dataTransfer.effectAllowed = "move"; dragFromDay.current = d; (e.currentTarget as HTMLElement).classList.add("dragging"); }}
                        onDragEnd={(e) => { (e.currentTarget as HTMLElement).classList.remove("dragging"); dragFromDay.current = null; setDropAt(null); setDropTarget(null); }}
                        onClick={() => canEdit && setNoteEdit({ note: it.note, date: d })}
                        title={`${it.note.driverName ?? "Everyone"}: ${it.note.text}`}
                      >
                        📝 {it.note.text}
                      </div>
                    ) : (
                      <div
                        data-id={it.id}
                        className={`ev compact cat-${mapCategory(it.job.jobType, it.job.customerName)}${it.job.stage !== "scheduled" ? " done" : ""}${flash === it.id ? " flash" : ""}`}
                        style={{ borderLeftColor: it.job.driverColor ?? "#98a2b3", ...(it.job.helperDriverColor ? { boxShadow: `inset 4px 0 0 ${it.job.helperDriverColor}` } : {}) }}
                        draggable={canEdit && it.job.stage === "scheduled"}
                        onDragStart={(e) => { onDragStart(e, it.job); dragFromDay.current = d; (e.currentTarget as HTMLElement).classList.add("dragging"); }}
                        onDragEnd={(e) => { (e.currentTarget as HTMLElement).classList.remove("dragging"); dragFromDay.current = null; setDropAt(null); setDropTarget(null); setDragNotes(null); }}
                        onClick={() => setOpenId(it.id)}
                        onContextMenu={(e) => { if (!canEdit || it.job.stage !== "scheduled") return; e.preventDefault(); setMenu({ job: it.job, x: e.clientX, y: e.clientY }); }}
                        title={[it.job.customerName, `${jobTypeLabel(it.job.jobType)}${it.job.scheduledTime ? ` · ${it.job.scheduledTime}` : ""}`, it.job.helperDriverName ? `${it.job.driverName} + ${it.job.helperDriverName}` : it.job.driverName, addressLine(it.job.address, it.job.city), it.job.stage === "scheduled" ? CALL_STATUS_LABELS[it.job.callStatus] : it.job.stage, it.job.collectCents !== null ? `Collect ${money(it.job.collectCents)}` : "", `${daysOnUs(it.job.createdAt)} days on us`].filter(Boolean).join("\n")}
                      >
                        {it.job.stage === "scheduled" ? <i className={`dot cs-dot-${it.job.callStatus}`} /> : <span className={`stage-tag st-${it.job.stage}`}>{it.job.stage === "submitted" ? "Sub" : "✓"}</span>}
                        <b>{it.job.customerName}</b>
                        {it.job.helperDriverName && <span className="ns-mini" title={`Team haul: ${it.job.driverName} + ${it.job.helperDriverName}`}>👥</span>}
                        {it.job.stage === "scheduled" && notesOf(it.job).length > 0 && <span className="ns-mini" title={`Scheduling note: ${notesOf(it.job).map((n) => n.text).join(" / ")}`}>🗒</span>}
                        {it.job.missingFromNetsuiteAt && <span className="ns-mini" title="Not in NetSuite's In Progress list anymore">⚠️</span>}
                        {it.job.collectCents !== null && <span className="ns-mini" title={`Collect ${money(it.job.collectCents)}`}>💵</span>}
                        {(it.job.deliveryMiles ?? 0) > 50 && !it.job.mileageFeeOff && <span className="ns-mini" title={`${it.job.deliveryMiles} road miles from the lot: mileage fee ${money(mileageFeeCents(it.job.deliveryMiles))}`}>📏</span>}
                      </div>
                    )}
                  </Fragment>
                ))}
                {dropAt?.day === d && dropAt.index >= items.length && items.length > 0 && <div className="drop-line" />}
              </section>
            );
          })}
        </div>
        {mapDay ? (
          <JobMap
            jobs={[]}
            lots={lots.data ?? []}
            routes={routesFor(mapDay).map((r) => ({ color: r.color, label: r.name, stops: r.stops, miles: r.miles }))}
            dayLabel={`Route for ${fmtDay(mapDay, { weekday: "long", month: "short", day: "numeric" })}`}
            onExitDay={() => setMapDay(null)}
            onOpen={setOpenId}
            big={mapBig}
            onToggleSize={toggleMap}
          />
        ) : (
          <JobMap jobs={pipeline} lots={lots.data ?? []} onOpen={setOpenId} onPinDrop={canEdit ? placeJob : undefined} onPinHover={setDropTarget} big={mapBig} onToggleSize={toggleMap} />
        )}
        </div>
      </div>

      {dragNotes && (
        <div className="drag-notes" role="status">
          <b>🗒 {dragNotes.name} has a scheduling note:</b>
          {dragNotes.notes.map((n) => <div key={n.id}>“{n.text}” <span className="muted small">· {n.author}</span></div>)}
        </div>
      )}
      {fuelFor && (
        <FuelOrderModal
          date={fuelFor}
          routes={routesFor(fuelFor)}
          lots={lots.data ?? []}
          onClose={() => setFuelFor(null)}
          onApply={(orders) => { orders.forEach(([id, sortOrder]) => move.mutate({ id, body: { sortOrder } })); setFuelFor(null); }}
        />
      )}
      {suggestFor && (
        <SuggestModal
          date={suggestFor}
          drivers={drivers}
          initialDriver={activeFilter}
          jobs={allPipeline}
          lots={lots.data ?? []}
          notesOf={notesOf}
          onClose={() => setSuggestFor(null)}
          onSchedule={(driverId, ids) => {
            const base = Math.max(0, ...itemsFor(suggestFor, false).map((x) => x.sortOrder));
            ids.forEach((id, i) => move.mutate({ id, body: { driverId, scheduledDate: suggestFor, sortOrder: base + 10 * (i + 1) } }));
            setSuggestFor(null);
          }}
        />
      )}
      {alreadyOn && (
        <Modal title="Already on the calendar" onClose={() => setAlreadyOn(null)}>
          <div className="form">
            <p><b>{alreadyOn.job.customerName}</b> is already scheduled:</p>
            {alreadyOn.others.map((o) => (
              <div key={o.id} className="already-row">
                <span>📅 <b>{o.scheduledDate ? fmtDay(o.scheduledDate, { weekday: "long", month: "short", day: "numeric" }) : "?"}</b>
                  {o.driverName ? <> with <i className="dot" style={{ background: o.driverColor ?? "#999" }} /> <b>{o.driverName}</b></> : null}
                  {o.helperDriverName ? <> + {o.helperDriverName}</> : null}
                  {o.scheduledTime ? ` at ${o.scheduledTime}` : ""}
                </span>
                <span className="muted small">{o.serial ? `SN ${o.serial}` : ""}{o.customerName !== alreadyOn.job.customerName ? ` · ${o.customerName}` : ""}</span>
                <button className="btn small" onClick={() => { const d = o.scheduledDate; setAlreadyOn(null); if (d) { setAnchor(weekStart(d)); setFlash(o.id); setTimeout(() => setFlash(null), 2500); } setOpenId(o.id); }}>Go to it</button>
              </div>
            ))}
            <p className="muted small">If this is a second building for the same customer, you can still schedule it.</p>
            <div className="row-end">
              <button className="btn" onClick={() => setAlreadyOn(null)}>Cancel</button>
              <button className="btn pri" onClick={() => { const go = alreadyOn.go; setAlreadyOn(null); go(); }}>Schedule this one anyway</button>
            </div>
          </div>
        </Modal>
      )}
      {confirmMove && (
        <Modal title={`Move ${confirmMove.job.customerName} → ${fmtDay(confirmMove.date)}?`} onClose={() => setConfirmMove(null)}>
          <div className="form">
            <NotesWarning notes={notesOf(confirmMove.job)} />
            <div className="row-end">
              <button className="btn" onClick={() => setConfirmMove(null)}>Cancel</button>
              <button className="btn pri" onClick={() => { confirmMove.go(); setConfirmMove(null); }}>Move anyway</button>
            </div>
          </div>
        </Modal>
      )}
      {openId && <JobDrawer id={openId} me={me} drivers={drivers} onClose={() => setOpenId(null)} />}
      {noteEdit && (
        <NoteModal
          note={noteEdit.note}
          date={noteEdit.date}
          drivers={drivers}
          defaultDriver={activeFilter}
          onClose={() => setNoteEdit(null)}
          onSaved={() => { setNoteEdit(null); qc.invalidateQueries({ queryKey: ["board"] }); }}
        />
      )}
      {menu && (
        <StatusMenu
          {...menu}
          onClose={() => setMenu(null)}
          onOpen={() => { setOpenId(menu.job.id); setMenu(null); }}
          onPick={(s) => { move.mutate({ id: menu.job.id, body: { callStatus: s } }); setMenu(null); }}
        />
      )}
      {adding && <NewJobModal drivers={drivers} onClose={() => setAdding(false)} />}
      {assign && (
        <AssignModal
          notes={notesOf(assign.job)}
          job={assign.job}
          date={assign.date}
          drivers={drivers}
          onClose={() => setAssign(null)}
          onSave={(driverId, time, helperId) => {
            move.mutate({ id: assign.job.id, body: { driverId, helperDriverId: helperId, scheduledDate: assign.date, scheduledTime: time, ...(assign.sortOrder ? { sortOrder: assign.sortOrder } : {}) } });
            assign.renumber?.();
            setAssign(null);
          }}
        />
      )}
    </div>
  );
}

function AssignModal({ job, date, drivers, notes, onClose, onSave }: {
  job: OfficeJob; date: string; notes: SchedulingNote[]; drivers: TeamMember[]; onClose: () => void; onSave: (driverId: string, time: string, helperId: string | null) => void;
}) {
  // Up to two drivers: the first tapped is the main driver, the second rides along (team haul).
  const [picked, setPicked] = useState<string[]>(job.stage === "scheduled" && job.driverId ? [job.driverId, ...(job.helperDriverId ? [job.helperDriverId] : [])] : []);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 2 ? [p[0]!, id] : [...p, id]));
  const driverId = picked[0] ?? "";
  const [time, setTime] = useState(job.scheduledTime ?? "");
  return (
    <Modal title={`${job.customerName} → ${fmtDay(date)}`} onClose={onClose}>
      <div className="form">
        <NotesWarning notes={notes} />
        <label>Driver</label>
        <div className="driver-pick">
          {drivers.map((d) => (
            <button key={d.id} type="button" className={`driver-chip${picked.includes(d.id) ? " on" : ""}`} style={{ borderColor: d.color }} onClick={() => toggle(d.id)}>
              <i className="dot" style={{ background: d.color }} /> {d.name}{picked.length === 2 && picked[1] === d.id ? <span className="muted small"> · 2nd</span> : null}
            </button>
          ))}
          {!drivers.length && <div className="error">Add a driver on the Team page first.</div>}
        </div>
        <p className="muted small" style={{ marginTop: -4 }}>
          {picked.length === 2 ? `👥 Team haul: ${drivers.find((d) => d.id === picked[0])?.name} + ${drivers.find((d) => d.id === picked[1])?.name}. Either can send the photos.` : "Tap a second driver to send two on this haul."}
        </p>
        <label>Time (optional)<input value={time} onChange={(e) => setTime(e.target.value)} placeholder="8:00 AM" /></label>
        <div className="row-end">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn pri" disabled={!driverId} onClick={() => onSave(driverId, time, picked[1] ?? null)}>Schedule</button>
        </div>
      </div>
    </Modal>
  );
}

function NewJobModal({ drivers, onClose }: { drivers: TeamMember[]; onClose: () => void }) {
  const qc = useQueryClient();
  // Private moves are the most common manual entry (they aren't in NetSuite), so the form starts there.
  const [f, setF] = useState({ customerName: "", phone: "", address: "", city: "", serial: "", building: "", balance: "", jobType: "private_move" as JobType, officeNotes: "", tloNotes: "" });
  const isPrivate = f.jobType === "private_move";
  const [err, setErr] = useState<unknown>(null);
  const [dupe, setDupe] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  // INV Hauls skip the pipeline: they go straight on the calendar, so pick the day and driver now.
  const isInv = f.jobType === "inv_haul";
  const [day, setDay] = useState("");
  const [driverId, setDriverId] = useState("");
  const create = useMutation({
    mutationFn: async (allowDuplicate: boolean) => {
      const job = await api.post<OfficeJob>("/jobs", isPrivate ? { ...f, serial: "", balance: "", allowDuplicate } : { ...f, allowDuplicate });
      if (isInv) return api.patch<OfficeJob>(`/jobs/${job.id}`, { scheduledDate: day, driverId });
      return job;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["board"] }); onClose(); },
    onError: (e) => { setErr(e); setDupe(!!(e as { body?: { duplicateOf?: string } }).body?.duplicateOf); },
  });
  return (
    <Modal title={isInv ? "Add an INV Haul to the calendar" : "Add a job to the pipeline"} onClose={onClose} wide>
      <form className="form grid2" onSubmit={(e) => { e.preventDefault(); create.mutate(false); }}>
        <label className="checkbox span2 private-toggle">
          <input type="checkbox" checked={isPrivate} onChange={(e) => setF({ ...f, jobType: e.target.checked ? "private_move" : "new" })} />
          <span><b>Private Move</b> <span className="muted">(not in NetSuite, no expense)</span></span>
        </label>
        <label>Customer name *<input value={f.customerName} onChange={set("customerName")} required autoFocus /></label>
        <label>Phone<input value={f.phone} onChange={set("phone")} inputMode="tel" /></label>
        <label className="span2">Address<input value={f.address} onChange={set("address")} /></label>
        <label>City<input value={f.city} onChange={set("city")} /></label>
        {!isPrivate && (
          <label>Job type
            <select value={f.jobType} onChange={set("jobType")}>{JOB_TYPES.filter((t) => t !== "private_move").map((t) => <option key={t} value={t}>{jobTypeLabel(t)}</option>)}</select>
          </label>
        )}
        {isInv && (
          <>
            <label>Day *<input type="date" value={day} onChange={(e) => setDay(e.target.value)} required /></label>
            <label>Driver *
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)} required>
                <option value="">Pick a driver…</option>
                {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
            <p className="muted small span2">INV Hauls go straight on the calendar; they don't wait in the pipeline. Put the lot after a bar in the name (e.g. "Lot move | Glencoe") to place it on the map.</p>
          </>
        )}
        {!isPrivate && <label>Serial #<input value={f.serial} onChange={set("serial")} /></label>}
        <label>Building (size / style)<input value={f.building} onChange={set("building")} placeholder="12x24 Side Lofted" /></label>
        {!isPrivate && <label>Balance owed ($, 0 = paid)<input value={f.balance} onChange={set("balance")} inputMode="decimal" /></label>}
        <label className="span2">Notes for the driver<textarea rows={2} value={f.officeNotes} onChange={set("officeNotes")} /></label>
        {(f.jobType === "repo" || f.jobType === "attempted_repo") && (
          <label className="span2">TLO addresses (one per line)<textarea rows={3} value={f.tloNotes} onChange={set("tloNotes")} placeholder={"12 Oak St, Hartselle, AL\n4 Pine Rd, Rainsville, AL"} /></label>
        )}
        <div className="span2">
          <ErrorText error={err} />
          <div className="row-end">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            {dupe && <button type="button" className="btn" onClick={() => create.mutate(true)}>Add anyway</button>}
            <button className="btn pri" disabled={create.isPending}>{create.isPending ? "Adding…" : isInv ? "Put on the calendar" : "Add to pipeline"}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}


function DaysBadge({ job, short }: { job: OfficeJob; short?: boolean }) {
  const d = daysOnUs(job.createdAt);
  const label = short ? `${d}d` : d === 0 ? "Today" : `${d} day${d === 1 ? "" : "s"}`;
  return <span className={`days${d >= 14 ? " old" : d >= 7 ? " aging" : ""}`} title={`${d} day${d === 1 ? "" : "s"} since this job was added`}>{label}</span>;
}

/** Right-click menu on a job: set the call status in one click. */
function StatusMenu({ job, x, y, onClose, onPick, onOpen }: { job: OfficeJob; x: number; y: number; onClose: () => void; onPick: (s: CallStatus) => void; onOpen: () => void }) {
  const left = Math.min(x, window.innerWidth - 220);
  const top = Math.min(y, window.innerHeight - 230);
  return (
    <div className="ctx-bg" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }}>
      <div className="ctx-menu card" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()} role="menu">
        <div className="ctx-title">{job.customerName}</div>
        {(Object.keys(CALL_STATUS_LABELS) as CallStatus[]).map((s) => (
          <button key={s} role="menuitem" className={job.callStatus === s ? "on" : ""} onClick={() => onPick(s)}>
            <span className={`pill cs-${s}`}><i className="dot" />{s === "attempted" ? "Log attempted call" : CALL_STATUS_LABELS[s]}</span>
            {job.callStatus === s && s !== "attempted" && <span className="muted small">current</span>}
          </button>
        ))}
        <div className="ctx-sep" />
        <button role="menuitem" onClick={onOpen}>✏️ Edit job…</button>
      </div>
    </div>
  );
}

/** Pipeline search: name (which carries the lot), address, city, phone (digits only) and serial. */
/** Higher = better match (a phone ending in the typed digits ranks first). */
function searchRank(j: OfficeJob, q: string): number {
  const d = q.replace(/\D/g, "");
  const phone = j.phone.replace(/\D/g, "");
  if (d.length >= 4 && phone.endsWith(d)) return 3;
  if (baseCustomerName(j.customerName).toLowerCase().startsWith(q.trim().toLowerCase())) return 2;
  return 1;
}

export function matchesSearch(j: OfficeJob, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [j.customerName, j.address, j.city, j.serial, j.building, j.tloNotes].join(" ").toLowerCase();
  const digits = j.phone.replace(/\D/g, "");
  return words.every((w) => {
    if (text.includes(w)) return true;
    const wd = w.replace(/\D/g, "");
    return wd.length >= 3 && (digits.includes(wd) || j.serial.replace(/\D/g, "").includes(wd));
  });
}

/** Add or edit a calendar note. Notes sit in the day's order like a job; drag them to reorder. */
function NoteModal({ note, date, drivers, defaultDriver, onClose, onSaved }: {
  note?: CalendarNote; date: string; drivers: TeamMember[]; defaultDriver: string; onClose: () => void; onSaved: () => void;
}) {
  const [text, setText] = useState(note?.text ?? "");
  const [driverId, setDriverId] = useState(note ? note.driverId ?? "" : defaultDriver);
  const save = useMutation({
    mutationFn: () => (note ? api.patch(`/notes/${note.id}`, { text, driverId: driverId || null }) : api.post("/notes", { date, text, driverId: driverId || null })),
    onSuccess: onSaved,
  });
  const del = useMutation({ mutationFn: () => api.del(`/notes/${note!.id}`), onSuccess: onSaved });
  return (
    <Modal title={`${note ? "Edit note" : "Add a note"} · ${fmtDay(date)}`} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label>Note<textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Pick up trailer at the shop" autoFocus required /></label>
        <label>For
          <select value={driverId} onChange={(e) => setDriverId(e.target.value)}>
            <option value="">Everyone</option>
            {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <p className="muted small">It's added at the end of the day. Drag it to put it between jobs. The driver sees it in their stops in that spot.</p>
        <ErrorText error={save.error || del.error} />
        <div className="row-end">
          {note && <button type="button" className="btn danger" onClick={() => confirm("Delete this note?") && del.mutate()}>Delete</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn pri" disabled={!text.trim() || save.isPending}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

function SuggestModal({ date, drivers, initialDriver, jobs, lots, notesOf, onClose, onSchedule }: {
  date: string; drivers: TeamMember[]; initialDriver: string; jobs: OfficeJob[]; lots: Lot[];
  notesOf: (j: OfficeJob) => SchedulingNote[];
  onClose: () => void; onSchedule: (driverId: string, jobIds: string[]) => void;
}) {
  const withHome = drivers.filter((d) => d.homeLat != null && d.homeLng != null);
  const [driverId, setDriverId] = useState(withHome.some((d) => d.id === initialDriver) ? initialDriver : withHome.length === 1 ? withHome[0]!.id : "");
  const [stops, setStops] = useState(3);
  const [priority, setPriority] = useState<SuggestPriority>("balanced");
  const driver = drivers.find((d) => d.id === driverId);
  const homePt = driver?.homeLat != null && driver.homeLng != null ? { lat: driver.homeLat, lng: driver.homeLng } : null;
  // Real road miles between home and every candidate stop (one distance table).
  const cand = useMemo(() => (homePt ? suggestCandidates(homePt, jobs, lots, priority) : []), [homePt?.lat, homePt?.lng, jobs, lots, priority]);
  const road = useRoadDist(homePt ? [homePt, ...cand.flatMap((l) => [l.from, l.to, ...(l.dropOptions ?? []).map((o) => o.pt)])] : []);
  const plans = useMemo(
    () => (homePt ? suggestDay(homePt, jobs, lots, stops, 3, priority, Date.now(), road.dist) : []),
    [homePt?.lat, homePt?.lng, jobs, lots, stops, priority, road.dist],
  );
  const onMap = jobs.filter((j) => j.lat !== null).length;
  const mi = (n: number) => `${Math.round(n)} mi`;
  return (
    <Modal title={`Suggest a day · ${fmtDay(date, { weekday: "long", month: "short", day: "numeric" })}`} onClose={onClose} wide>
      <div className="form">
        <label>Driver</label>
        <div className="driver-pick">
          {drivers.map((d) => {
            const ok = d.homeLat != null && d.homeLng != null;
            return (
              <button key={d.id} type="button" disabled={!ok} title={ok ? d.homeAddress : "Add their home on the Team page first"}
                className={`driver-chip${driverId === d.id ? " on" : ""}`} style={{ borderColor: d.color, opacity: ok ? 1 : 0.45 }} onClick={() => setDriverId(d.id)}>
                <i className="dot" style={{ background: d.color }} /> {d.name}{ok ? <span className="muted small"> · {d.homeAddress}</span> : <span className="muted small"> · no home set</span>}
              </button>
            );
          })}
        </div>
        <div className="row-wrap" style={{ gap: 8, alignItems: "center" }}>
          <span className="muted small">Stops:</span>
          <div className="seg small-seg">
            {[2, 3].map((n) => <button key={n} type="button" className={stops === n ? "on" : ""} onClick={() => setStops(n)}>{n}</button>)}
          </div>
          <span className="muted small" style={{ marginLeft: 8 }}>Priority:</span>
          <div className="seg small-seg">
            {([["fuel", "⛽ Fuel"], ["balanced", "⚖️ Balanced"], ["oldest", "⏳ Oldest first"]] as [SuggestPriority, string][]).map(([k, l]) => (
              <button key={k} type="button" className={priority === k ? "on" : ""} onClick={() => setPriority(k)}>{l}</button>
            ))}
          </div>
        </div>
        <div className="muted small" style={{ marginTop: -4 }}>
          {priority === "balanced" ? "Older contracts first, as long as they don't add much driving." : priority === "oldest" ? "Gets the oldest contracts out, even if it means more miles." : "Shortest drive only, regardless of age."}{" "}
          From {onMap} pipeline job{onMap === 1 ? "" : "s"} on the map. {road.loading ? "Getting road miles…" : road.road ? "Real road miles, home to home." : "Miles are estimates (road miles unavailable), home to home."}
        </div>
        {!driver ? <div className="muted">Pick a driver.</div> : plans.length === 0 ? <div className="muted">No pipeline jobs on the map to suggest.</div> : plans.map((p, i) => (
          <div key={i} className={`card pad suggest-plan${i === 0 ? " best" : ""}`}>
            <div className="row">
              <b>{i === 0 ? "⭐ Best: " : `Option ${i + 1}: `}{mi(p.miles)} total</b>
              <span className="muted small">{mi(p.loadedMiles)} loaded · {mi(p.miles - p.loadedMiles)} empty · {mi(p.miles / p.legs.length)} per job · ⏳ {Math.round((p.ageDays ?? 0) / p.legs.length)} days waiting on average</span>
            </div>
            <div className="muted small mt">🏠 Leave home ({driver.homeAddress})</div>
            <ol className="suggest-legs">
              {p.legs.map((l) => {
                const j = jobs.find((x) => x.id === l.job.id)!;
                const notes = notesOf(j);
                return (
                  <li key={l.job.id}>
                    <b>{baseCustomerName(j.customerName)}</b> <JobTypePill type={j.jobType} />{" "}
                    <span className="small muted">
                      {l.fromLabel !== l.toLabel ? `${l.fromLabel} → ${l.toLabel}` : addressLine(j.address, j.city)}
                      {l.note ? ` · ${l.note}` : ""}{j.geoApprox ? " · town only" : ""} · {CALL_STATUS_LABELS[j.callStatus]} · {daysOnUs(j.createdAt)} days on us
                    </span>
                    {notes.length > 0 && <div className="small sched-inline">🗒 {notes.map((n) => n.text).join(" / ")}</div>}
                  </li>
                );
              })}
            </ol>
            <div className="muted small">🏠 Back home</div>
            <div className="row-end">
              <button className="btn pri small" onClick={() => onSchedule(driver.id, p.legs.map((l) => l.job.id))}>Schedule these {p.legs.length} for {driver.name}</button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

type DayRoute = { driverId: string; name: string; color: string; home: Pt | null; jobs: OfficeJob[]; legs: Leg[]; miles: number };

/** Best order for one driver's stops (all orders up to 7 stops). */
function bestOrder(home: Pt | null, legs: Leg[], dist: DistFn): Leg[] {
  if (legs.length < 2 || legs.length > 7) return legs;
  const start = home ?? legs[0]!.from;
  let best = legs, bestMiles = planMiles(start, legs, dist).miles;
  const perm = (rest: Leg[], acc: Leg[]) => {
    if (!rest.length) { const m = planMiles(start, acc, dist).miles; if (m < bestMiles - 0.01) { bestMiles = m; best = acc; } return; }
    rest.forEach((l, i) => perm([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, l]));
  };
  perm(legs, []);
  return best;
}

function FuelOrderModal({ date, routes, onClose, onApply }: {
  date: string; routes: DayRoute[]; lots: Lot[]; onClose: () => void; onApply: (orders: [string, number][]) => void;
}) {
  const road = useRoadDist(routes.flatMap((r) => [...(r.home ? [r.home] : []), ...r.legs.flatMap((l) => [l.from, l.to, ...(l.dropOptions ?? []).map((o) => o.pt)])]));
  const plans = routes.filter((r) => r.legs.length > 1).map((r) => {
    const start = r.home ?? r.legs[0]!.from;
    const now = planMiles(start, r.legs, road.dist).miles;
    const best = planMiles(start, bestOrder(r.home, r.legs, road.dist), road.dist);
    const order = best.legs; // repo drops filled in for the new order
    const next = best.miles;
    return { r, order, now, next, changed: order.some((l, i) => l.job.id !== r.legs[i]!.job.id) };
  });
  const orders: [string, number][] = plans.filter((p) => p.changed).flatMap((p) => {
    // Reuse the jobs' own slots so notes between them stay where they are.
    const slots = p.r.legs.map((l) => p.r.jobs.find((j) => j.id === l.job.id)!.sortOrder).sort((a, b) => a - b);
    return p.order.map((l, i) => [l.job.id, slots[i]!] as [string, number]);
  });
  return (
    <Modal title={`Fuel-efficient order · ${fmtDay(date, { weekday: "long", month: "short", day: "numeric" })}`} onClose={onClose} wide>
      <div className="form">
        {plans.length === 0 && <div className="muted">No driver has 2 or more jobs with a map location this day.</div>}
        {plans.map(({ r, order, now, next, changed }) => (
          <div key={r.driverId} className="card pad suggest-plan">
            <div className="row">
              <b><i className="dot" style={{ background: r.color }} /> {r.name}</b>
              <span className="small">{changed ? <><s className="muted">{Math.round(now)} mi</s> → <b>{Math.round(next)} mi</b> <span className="ok-text">saves ~{Math.round(now - next)} mi</span></> : <span className="ok-text">Already the shortest order ({Math.round(now)} mi)</span>}</span>
            </div>
            {!r.home && <div className="muted small">No home set for {r.name} (Team page), so this starts at the first stop.</div>}
            <ol className="suggest-legs">
              {order.map((l) => (
                <li key={l.job.id}><b>{baseCustomerName(l.job.customerName)}</b> <span className="small muted">{l.fromLabel !== l.toLabel ? `${l.fromLabel} → ${l.toLabel}` : ""}</span></li>
              ))}
            </ol>
          </div>
        ))}
        <p className="muted small">{road.loading ? "Getting road miles…" : road.road ? "Real road miles, home to home." : "Miles are estimates (road miles unavailable), home to home."} Jobs without a map location keep their place.</p>
        <div className="row-end">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn pri" disabled={!orders.length} onClick={() => onApply(orders)}>{orders.length ? "Use this order" : "Nothing to change"}</button>
        </div>
      </div>
    </Modal>
  );
}

const canEditEarly = (me: Me) => me.permissions.editSchedule;
