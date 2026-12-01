import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { roadMiles, tableDist, type DistFn, type Pt } from "../../shared/route";
import { api } from "./api";

/**
 * Road miles between any of these points (one OSRM distance table, cached by the server for a week).
 * Falls back to the straight-line estimate while loading or if the router can't answer.
 */
export function useRoadDist(points: Pt[]): { dist: DistFn; road: boolean; loading: boolean } {
  const uniq = [...new Map(points.map((p) => [`${p.lat.toFixed(5)},${p.lng.toFixed(5)}`, p])).values()].slice(0, 60);
  const c = uniq.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(";");
  const q = useQuery({
    queryKey: ["road-table", c],
    queryFn: () => api.get<{ ok: boolean; miles?: (number | null)[][] }>(`/route/table?c=${encodeURIComponent(c)}`).catch(() => ({ ok: false as const })),
    enabled: uniq.length >= 2,
    staleTime: Infinity,
  });
  const d = q.data;
  const miles = d && d.ok && "miles" in d ? d.miles : undefined;
  // Build the lookup once per answer (Suggest re-runs its route math whenever this changes).
  const dist = useMemo(() => (miles ? tableDist(c.split(";").map((x) => { const [lng, lat] = x.split(",").map(Number); return { lat: lat!, lng: lng! }; }), miles) : roadMiles), [miles, c]);
  return { dist, road: !!miles, loading: q.isLoading && uniq.length >= 2 };
}
