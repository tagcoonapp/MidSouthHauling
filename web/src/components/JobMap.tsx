import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { api } from "../api";
import { roadMiles } from "../../../shared/route";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { CALL_STATUS_LABELS, daysOnUs, mapCategory, type Lot, type MapCategory, type OfficeJob } from "../../../shared/domain";
import { addressLine, jobTypeLabel, money } from "../util";

export const MAP_COLORS: Record<MapCategory, string> = {
  sale: "#16a34a", // New / Used
  shop_build: "#2563eb",
  inv_haul: "#d97706", // shed-shaped pin
  repo: "#dc2626", // Repo / Attempted Repo
  private_move: "#9333ea",
};
const LABELS: Record<MapCategory, string> = { sale: "New / Used", shop_build: "Shop Build", inv_haul: "INV Haul", repo: "Repo", private_move: "Private Move" };
// OpenFreeMap: free map tiles, no key, no usage limits, OK for business use.
const STYLE = "https://tiles.openfreemap.org/styles/liberty";

/** A little shed (roofline) for INV Haul pins. */
const shedSvg = (color: string, size: number) =>
  `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="M12 2 L23 11 L20 11 L20 22 L4 22 L4 11 L1 11 Z" fill="${color}" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Pipeline jobs as colored pins. Click a pin for details; press and drag a pin onto a calendar day to schedule it.
 * The map grabs mouse-downs for panning (so the browser's drag-and-drop never starts), so pins use their own
 * pointer drag: a label follows the pointer and the drop goes to whatever [data-drop] element is under it.
 */
export interface RouteStop { pt: { lat: number; lng: number }; kind: "home" | "customer" | "lot"; label: string; n?: number; jobId?: string; /** Job-type color (customer stops). */ color?: string }
export interface MapRoute { color: string; label: string; stops: RouteStop[]; miles: number }

/** One color per leg of the day, so each stretch of road is easy to tell apart. */
export const LEG_COLORS = ["#2563eb", "#e11d48", "#16a34a", "#f59e0b", "#9333ea", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5"];

type RoadAnswer = { ok: boolean; legs?: { miles: number; coords: [number, number][] }[] };
interface DrawLeg { routeIdx: number; color: string; coords: [number, number][]; miles: number; road: boolean; from: RouteStop; to: RouteStop }

export function JobMap({ jobs, lots = [], routes, dayLabel, onExitDay, onOpen, onPinDrop, onPinHover, big, onToggleSize }: {
  jobs: OfficeJob[];
  /** "Show on map" for one day: each driver's route, home → stops → home. */
  routes?: MapRoute[];
  dayLabel?: string;
  onExitDay?: () => void;
  /** Premier lots, drawn as small gray markers under the job pins. */
  lots?: Lot[];
  onOpen: (id: string) => void;
  onPinDrop?: (jobId: string, target: string) => void;
  onPinHover?: (target: string | null) => void;
  big?: boolean;
  onToggleSize?: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const fitted = useRef(false);
  /** The one pin hover card showing (so a pin swapped out mid-hover can't leave its card behind). */
  const hoverCard = useRef<maplibregl.Popup | null>(null);
  const clearHover = () => { hoverCard.current?.remove(); hoverCard.current = null; };
  const [mapReady, setMapReady] = useState(false);
  const [showLots, setShowLots] = useState(() => { try { return localStorage.getItem("mapLots") !== "0"; } catch { return true; } });
  const toggleLots = () => setShowLots((v) => { try { localStorage.setItem("mapLots", v ? "0" : "1"); } catch { /* private mode */ } return !v; });

  // Premier lots: one map layer with the Premier barn logo (fast even with every lot in the country).
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const data: maplibregl.GeoJSONSourceSpecification["data"] & object = {
      type: "FeatureCollection",
      features: lots.filter((l) => l.lat !== null && l.lng !== null).map((l) => ({
        type: "Feature", geometry: { type: "Point", coordinates: [l.lng!, l.lat!] }, properties: { name: l.name, address: l.address, phone: l.phone },
      })),
    };
    const apply = async () => {
      if (!m.hasImage("premier-lot")) {
        const img = await m.loadImage("/premier-lot.png").catch(() => null);
        if (img && !m.hasImage("premier-lot")) m.addImage("premier-lot", img.data, { pixelRatio: 2 });
      }
      const src = m.getSource("lots") as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(data);
      else {
        m.addSource("lots", { type: "geojson", data });
        m.addLayer({
          id: "lots", type: "symbol", source: "lots",
          layout: { "icon-image": "premier-lot", "icon-size": ["interpolate", ["linear"], ["zoom"], 4, 0.55, 8, 0.85, 12, 1], "icon-allow-overlap": true, "icon-ignore-placement": true },
        });
        const hover = new maplibregl.Popup({ offset: 12, closeButton: false, closeOnClick: false, className: "map-hover", maxWidth: "280px" });
        m.on("mouseenter", "lots", (e) => {
          const f = e.features?.[0];
          if (!f) return;
          m.getCanvas().style.cursor = "default";
          const p = f.properties as { name: string; address: string; phone: string };
          hover.setLngLat((f.geometry as unknown as { coordinates: [number, number] }).coordinates).setHTML(
            `<b>${esc(p.name)}</b><div class="hv-type" style="color:#3a9b35">Premier lot</div>` +
              (p.address ? `<div><span class="hl">Address</span> ${esc(p.address)}</div>` : "") +
              (p.phone ? `<div><span class="hl">Phone</span> ${esc(p.phone)}</div>` : ""),
          ).addTo(m);
        });
        m.on("mouseleave", "lots", () => { m.getCanvas().style.cursor = ""; hover.remove(); });
      }
      m.setLayoutProperty("lots", "visibility", showLots ? "visible" : "none");
    };
    if (m.isStyleLoaded()) void apply();
    else m.once("idle", () => void apply());
  }, [lots, showLots, mapReady]);

  // Day routes: ask the road router for each driver's route; fall back to straight lines if it can't answer.
  const roadQs = useQueries({
    queries: (routes ?? []).map((r) => {
      const c = r.stops.map((x) => `${x.pt.lng.toFixed(5)},${x.pt.lat.toFixed(5)}`).join(";");
      return { queryKey: ["road", c], queryFn: () => api.get<RoadAnswer>(`/route?c=${encodeURIComponent(c)}`).catch((): RoadAnswer => ({ ok: false })), enabled: r.stops.length > 1, staleTime: Infinity };
    }),
  });
  const drawLegs: DrawLeg[] = useMemo(() => {
    const out: DrawLeg[] = [];
    (routes ?? []).forEach((r, ri) => {
      const road = roadQs[ri]?.data;
      for (let i = 0; i + 1 < r.stops.length; i++) {
        const a = r.stops[i]!, b = r.stops[i + 1]!;
        const rl = road?.ok ? road.legs?.[i] : undefined;
        out.push({
          routeIdx: ri, color: LEG_COLORS[out.length % LEG_COLORS.length]!, from: a, to: b, road: !!rl,
          coords: rl?.coords.length ? rl.coords : [[a.pt.lng, a.pt.lat], [b.pt.lng, b.pt.lat]],
          miles: rl ? rl.miles : roadMiles(a.pt, b.pt),
        });
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routes, ...roadQs.map((q) => q.data)]);
  const stopMarkers = useRef<maplibregl.Marker[]>([]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const data = {
      type: "FeatureCollection" as const,
      features: drawLegs.map((l) => ({ type: "Feature" as const, geometry: { type: "LineString" as const, coordinates: l.coords }, properties: { color: l.color, dashed: l.road ? 0 : 1 } })),
    };
    const apply = () => {
      const src = m.getSource("routes") as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(data);
      else {
        m.addSource("routes", { type: "geojson", data });
        m.addLayer({ id: "routes-casing", type: "line", source: "routes", paint: { "line-color": "#fff", "line-width": 8, "line-opacity": 0.95 }, layout: { "line-join": "round", "line-cap": "round" } });
        m.addLayer({ id: "routes", type: "line", source: "routes", filter: ["==", ["get", "dashed"], 0], paint: { "line-color": ["get", "color"], "line-width": 5 }, layout: { "line-join": "round", "line-cap": "round" } });
        m.addLayer({ id: "routes-straight", type: "line", source: "routes", filter: ["==", ["get", "dashed"], 1], paint: { "line-color": ["get", "color"], "line-width": 4, "line-dasharray": [2, 1.2] }, layout: { "line-join": "round", "line-cap": "round" } });
      }
    };
    if (m.isStyleLoaded()) apply();
    else m.once("idle", apply);
    // Fit the whole day (roads included) once they're known.
    if (drawLegs.length) {
      const b = new maplibregl.LngLatBounds();
      drawLegs.forEach((l) => l.coords.forEach((c) => b.extend(c)));
      m.fitBounds(b, { padding: { top: 50, bottom: 70, left: 60, right: 60 }, maxZoom: 11, duration: 400 });
    }
  }, [drawLegs, mapReady]);

  // Numbered stop pins: big circles at customers, small squares at lots, a house for home. Click a job's pin to open it.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    stopMarkers.current.forEach((mk) => mk.remove());
    stopMarkers.current = [];
    const seen = new Set<string>();
    (routes ?? []).forEach((r) => r.stops.forEach((st) => {
      const key = `${st.kind}:${st.n ?? ""}:${st.pt.lat},${st.pt.lng}:${r.label}`;
      if (seen.has(key)) return;
      seen.add(key);
      const el = document.createElement("div");
      el.className = `stop-pin ${st.kind}`;
      if (st.kind === "home") { el.textContent = "🏠"; el.style.borderColor = r.color; }
      else { el.textContent = String(st.n); if (st.kind === "customer" && st.color) el.style.background = st.color; }
      el.title = `${st.n ? `#${st.n} · ` : ""}${st.label}${(routes?.length ?? 0) > 1 ? ` (${r.label})` : ""}`;
      if (st.jobId) el.addEventListener("click", (e) => { e.stopPropagation(); cb.current.onOpen(st.jobId!); });
      const mk = new maplibregl.Marker({ element: el }).setLngLat([st.pt.lng, st.pt.lat]).addTo(m);
      mk.getElement().style.zIndex = st.kind === "customer" ? "3" : "2";
      stopMarkers.current.push(mk);
    }));
  }, [routes, mapReady]);
  const cb = useRef({ onOpen, onPinDrop, onPinHover });
  cb.current = { onOpen, onPinDrop, onPinHover };

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = new maplibregl.Map({ container: el.current, style: STYLE, center: [-85.8, 34.2], zoom: 6.3, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.current = m;
    setMapReady(true);
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(el.current);
    // Moving the map or leaving it always clears the hover card.
    m.on("movestart", clearHover);
    const box = el.current;
    box.addEventListener("mouseleave", clearHover);
    return () => { ro.disconnect(); box.removeEventListener("mouseleave", clearHover); clearHover(); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    clearHover(); // the pins are rebuilt (e.g. a background refresh): don't leave a card from an old pin
    markers.current.forEach((mk) => mk.remove());
    markers.current = [];
    const placed = jobs.filter((j) => j.lat !== null && j.lng !== null);
    for (const j of placed) {
      const cat = mapCategory(j.jobType, j.customerName);
      const days = daysOnUs(j.createdAt);
      const dot = document.createElement("div");
      dot.className = `map-pin${cat === "inv_haul" ? " shed" : ""}${j.geoApprox && cat !== "inv_haul" ? " approx" : ""}`; // INV hauls go lot to lot: no "?" needed
      if (cat === "inv_haul") dot.innerHTML = shedSvg(MAP_COLORS[cat], 24);
      else dot.style.background = MAP_COLORS[cat];
      dot.dataset.jobId = j.id;
      dot.dataset.color = MAP_COLORS[cat];
      const popup = makePopup(j, cat, days);
      // Hover: a quick card with the customer's info (no click needed).
      const hover = makeHover(j, cat, days);
      dot.addEventListener("mouseenter", () => {
        clearHover();
        if (popup.isOpen() || document.querySelector(".pin-ghost")) return;
        hover.setLngLat([j.lng!, j.lat!]).addTo(m);
        hoverCard.current = hover;
      });
      dot.addEventListener("mouseleave", clearHover);
      dot.addEventListener("pointerdown", (e) => { clearHover(); startPinDrag(e, j, dot, m, popup); });
      // The map closes popups on any click; keep the pin's own click from reaching it.
      dot.addEventListener("click", (e) => e.stopPropagation());
      const mk = new maplibregl.Marker({ element: dot }).setLngLat([j.lng!, j.lat!]).addTo(m);
      mk.getElement().style.zIndex = "1";
      markers.current.push(mk);
    }
    if (placed.length && !fitted.current) {
      const b = new maplibregl.LngLatBounds();
      placed.forEach((j) => b.extend([j.lng!, j.lat!]));
      m.fitBounds(b, { padding: 50, maxZoom: 11, duration: 0 });
      fitted.current = true;
    }
  }, [jobs]);

  function makeHover(j: OfficeJob, cat: MapCategory, days: number) {
    const line = (label: string, v: string | null | undefined) => (v ? `<div><span class="hl">${label}</span> ${esc(v)}</div>` : "");
    return new maplibregl.Popup({ offset: 12, closeButton: false, closeOnClick: false, className: "map-hover", maxWidth: "300px" }).setHTML(
      `<b>${esc(j.customerName)}</b>` +
        `<div class="hv-type" style="color:${MAP_COLORS[cat]}">${esc(jobTypeLabel(j.jobType))}${cat === "shop_build" && j.jobType !== "shop_build" ? " (shop-build lot)" : ""}</div>` +
        line("Address", addressLine(j.address, j.city) + (j.geoApprox ? " (town only)" : "")) +
        line("Phone", j.phone) +
        line("Serial", j.serial) +
        line("Building", j.building) +
        line("Balance", j.balanceCents === null ? null : j.balanceCents ? money(j.balanceCents) : "None") +
        line("Calls", `${CALL_STATUS_LABELS[j.callStatus]}${j.callAttempts ? ` (${j.callAttempts} attempt${j.callAttempts === 1 ? "" : "s"})` : ""}`) +
        line("On us", days === 0 ? "Added today" : `${days} day${days === 1 ? "" : "s"}`) +
        (j.officeNotes ? line("Notes", j.officeNotes.length > 120 ? j.officeNotes.slice(0, 120) + "…" : j.officeNotes) : "") +
        `<div class="hv-hint">${cb.current.onPinDrop ? "Click for options · drag onto a day to schedule" : "Click for options"}</div>`,
    );
  }

  function makePopup(j: OfficeJob, cat: MapCategory, days: number) {
    const popup = new maplibregl.Popup({ offset: 12, closeButton: true }).setHTML(
      `<b>${esc(j.customerName)}</b><br>${esc(jobTypeLabel(j.jobType))}${cat === "shop_build" && j.jobType !== "shop_build" ? " (shop-build lot)" : ""}` +
        `<br>${esc(addressLine(j.address, j.city))}${j.geoApprox ? " <i>(town only)</i>" : ""}` +
        `<br>${days === 0 ? "Added today" : `${days} day${days === 1 ? "" : "s"} on us`}${j.balanceCents ? ` · owes ${esc(money(j.balanceCents))}` : ""}` +
        `<br><button class="map-open" data-open="${esc(j.id)}">Open job</button>`,
    );
    popup.on("open", () => {
      popup.getElement()?.querySelector("[data-open]")?.addEventListener("click", () => { popup.remove(); cb.current.onOpen(j.id); });
    });
    return popup;
  }

  /** Press on a pin: a short press opens the popup; moving more than a few pixels drags it toward the calendar. */
  function startPinDrag(e: PointerEvent, j: OfficeJob, dot: HTMLElement, m: maplibregl.Map, popup: maplibregl.Popup) {
    e.stopPropagation();
    e.preventDefault();
    const x0 = e.clientX, y0 = e.clientY;
    let ghost: HTMLDivElement | null = null;
    let target: string | null = null;
    m.dragPan.disable();
    const targetAt = (x: number, y: number) => {
      if (ghost) ghost.style.display = "none";
      const t = (document.elementFromPoint(x, y)?.closest("[data-drop]") as HTMLElement | null)?.dataset.drop ?? null;
      if (ghost) ghost.style.display = "";
      return t;
    };
    const move = (ev: PointerEvent) => {
      if (!cb.current.onPinDrop) return;
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!ghost) {
        ghost = document.createElement("div");
        ghost.className = "pin-ghost";
        ghost.textContent = j.customerName;
        ghost.style.borderLeftColor = dot.dataset.color ?? "";
        document.body.appendChild(ghost);
        popup.remove();
      }
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY + 8}px`;
      const t = targetAt(ev.clientX, ev.clientY);
      if (t !== target) { target = t; cb.current.onPinHover?.(t); }
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      m.dragPan.enable();
      if (ghost) {
        const t = targetAt(ev.clientX, ev.clientY);
        ghost.remove();
        cb.current.onPinHover?.(null);
        if (t) cb.current.onPinDrop?.(j.id, t);
      } else {
        popup.setLngLat([j.lng!, j.lat!]).addTo(m);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const unplaced = jobs.filter((j) => j.lat === null || j.lng === null).length;
  return (
    <section className="map-card card">
      <div className="map-head">
        <div className="row-wrap" style={{ gap: 8 }}>
          <b>Pipeline map {onPinDrop && <span className="muted small" style={{ fontWeight: 400 }}>· drag a pin onto a day to schedule it</span>}</b>
          {onToggleSize && <button className="btn small" onClick={onToggleSize}>{big ? "⤡ Smaller map" : "⤢ Bigger map"}</button>}
        </div>
        <div className="legend">
          {(Object.keys(MAP_COLORS) as MapCategory[]).map((c) => (
            <span key={c}>
              {c === "inv_haul" ? <i className="shed-key" dangerouslySetInnerHTML={{ __html: shedSvg(MAP_COLORS[c], 14) }} /> : <i className="dot" style={{ background: MAP_COLORS[c] }} />} {LABELS[c]}
            </span>
          ))}
          {jobs.some((j) => j.geoApprox && j.lat !== null && j.jobType !== "inv_haul") && <span title="The exact address wasn't found, so the pin is in the middle of the town"><i className="approx-key">?</i> Town only</span>}
          {lots.length > 0 && (
            <label className="lots-toggle"><input type="checkbox" checked={showLots} onChange={toggleLots} /> <img className="lot-key" src="/premier-lot-14.png" alt="" /> Premier lots</label>
          )}
          {unplaced > 0 && <span className="muted">· {unplaced} not on the map yet</span>}
        </div>
      </div>
      {dayLabel && (
        <div className="map-day-banner">
          <span>🗺 <b>{dayLabel}</b>{routes?.length ? ` · ${routes.map((r, ri) => {
            const ls = drawLegs.filter((l) => l.routeIdx === ri);
            const road = ls.length > 0 && ls.every((l) => l.road);
            return `${r.label} ${road ? "" : "~"}${Math.round(ls.reduce((t, l) => t + l.miles, 0))} mi`;
          }).join(" · ")}` : " · no jobs with a map location"}</span>
          {onExitDay && <button className="btn small" onClick={onExitDay}>Back to pipeline</button>}
        </div>
      )}
      <div ref={el} className="map-canvas" />
      {dayLabel && (routes?.length ?? 0) > 0 && (
        <div className="route-list">
          {(routes ?? []).map((r, ri) => {
            const ls = drawLegs.filter((l) => l.routeIdx === ri);
            const road = ls.length > 0 && ls.every((l) => l.road);
            const loading = roadQs[ri]?.isLoading;
            return (
              <div key={ri} className="route-driver">
                <div className="route-head"><i className="dot" style={{ background: r.color }} /> <b>{r.label}</b>
                  <span className="muted small"> · {Math.round(ls.reduce((t, l) => t + l.miles, 0))} mi {loading ? "(finding roads…)" : road ? "by road" : "straight-line estimate (road route unavailable)"}</span>
                </div>
                <ol className="route-steps">
                  {r.stops[0] && <li className="home"><span className="rs-num">🏠</span><span>{r.stops[0].label}</span></li>}
                  {ls.map((l, i) => (
                    <li key={i}>
                      <span className="rs-leg" style={{ background: l.color }} title={`Leg ${i + 1}`} />
                      <span className={`rs-num ${l.to.kind}`} style={l.to.kind === "customer" && l.to.color ? { background: l.to.color } : undefined}>{l.to.kind === "home" ? "🏠" : l.to.n}</span>
                      <span>{l.to.label} <span className="muted small">· {Math.round(l.miles * 10) / 10} mi</span></span>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
