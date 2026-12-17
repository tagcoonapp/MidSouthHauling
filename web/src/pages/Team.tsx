import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { DRIVER_COLORS, ROLES, ROLE_LABELS, type Me, type Role, type TeamMember } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText, Modal } from "../components/bits";
import { useTeam } from "./Board";

const ROLE_HELP: Record<Role, string> = {
  driver: "Sees only their own schedule. Uploads photos and notes. Never sees money.",
  owner: "Sees the calendar, pipeline and completed jobs, and can edit the calendar. Doesn't see pending expenses.",
  scheduler: "Sees and edits everything, approves expenses, manages the team.",
};

export function Team({ me }: { me: Me }) {
  const qc = useQueryClient();
  const team = useTeam();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const toggle = useMutation({
    mutationFn: (u: TeamMember) => api.patch(`/team/${u.id}`, { active: !u.active }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["team"] }),
  });
  return (
    <div>
      <div className="top">
        <div><h1>Team</h1><div className="muted">Add drivers and owners and give them a username and password.</div></div>
        <button className="btn pri" onClick={() => setAdding(true)}>＋ Add person</button>
      </div>
      <ErrorText error={toggle.error} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Color</th><th>Pay</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {(team.data ?? []).map((u) => (
              <tr key={u.id} style={{ opacity: u.active ? 1 : 0.5 }}>
                <td><b>{u.name}</b></td>
                <td>{u.username}</td>
                <td>{ROLE_LABELS[u.role]}</td>
                <td><i className="dot big" style={{ background: u.color }} /></td>
                <td className="small">{u.role === "driver" ? payText(u) : <span className="muted">—</span>}</td>
                <td>{u.active ? "Active" : "Turned off"}</td>
                <td className="row-end">
                  <button className="btn small" onClick={() => setEditing(u)}>Edit</button>
                  {u.id !== me.id && <button className="btn small" onClick={() => toggle.mutate(u)}>{u.active ? "Turn off" : "Turn on"}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <PersonModal me={me} onClose={() => setAdding(false)} />}
      {editing && <PersonModal me={me} person={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const payText = (u: TeamMember) =>
  u.payHaulPct == null && u.payRepoPct == null ? <span className="muted">Not set</span>
  : <>Hauls {u.payHaulPct ?? "—"}% · Repos {u.payRepoPct ?? "—"}%</>;

const pctStr = (v: number | null | undefined) => (v == null ? "" : String(v));

function PersonModal({ me, person, onClose }: { me: Me; person?: TeamMember; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(person?.name ?? "");
  const [username, setUsername] = useState(person?.username ?? "");
  const [role, setRole] = useState<Role>(person?.role ?? "driver");
  const [color, setColor] = useState(person?.color ?? "");
  const [password, setPassword] = useState("");
  const [haul, setHaul] = useState(pctStr(person?.payHaulPct));
  const [repo, setRepo] = useState(pctStr(person?.payRepoPct));
  const [home, setHome] = useState(person?.homeAddress ?? "");
  const [phone, setPhone] = useState(person?.phone ?? "");
  const [confirmsCash, setConfirmsCash] = useState(!!person?.confirmsCollections);
  const [seesInv, setSeesInv] = useState<number>(person?.seesInventory ?? 0);
  const save = useMutation({
    mutationFn: async () => {
      const pay = role === "driver" ? {
        payHaulPct: haul.trim() === "" ? null : haul, payRepoPct: repo.trim() === "" ? null : repo,
        ...(home.trim() !== (person?.homeAddress ?? "") ? { homeAddress: home } : {}),
        ...(phone.trim() !== (person?.phone ?? "") ? { phone } : {}),
      } : {};
      const office = role !== "driver" ? { confirmsCollections: confirmsCash, seesInventory: seesInv } : { seesInventory: seesInv };
      if (person) return api.patch(`/team/${person.id}`, { name, role, color: color || undefined, password: password || undefined, ...pay, ...office });
      const made = await api.post<TeamMember>("/team", { name, username, role, color: color || undefined, password });
      if (role === "driver" && (haul || repo || home || phone)) await api.patch(`/team/${made.id}`, pay);
      if ((role !== "driver" && confirmsCash) || seesInv) await api.patch(`/team/${made.id}`, office);
      return made;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["team"] }); onClose(); },
  });
  return (
    <Modal title={person ? `Edit ${person.name}` : "Add a person"} onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label>Username<input value={username} disabled={!!person} autoCapitalize="none" onChange={(e) => setUsername(e.target.value)} required /></label>
        <label>Role
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={person?.id === me.id}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
        </label>
        <p className="muted small">{ROLE_HELP[role]}</p>
        <label>Calendar color</label>
        <div className="row-wrap">
          {DRIVER_COLORS.map((c) => (
            <button type="button" key={c} className={`swatch${color === c ? " on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={c} />
          ))}
        </div>
        {role !== "driver" && (
          <label className="checkbox">
            <input type="checkbox" checked={confirmsCash} onChange={(e) => setConfirmsCash(e.target.checked)} />
            <span>Confirms drivers' cash collections</span>
          </label>
        )}
        {role !== "scheduler" && (
          <label>Inventory tab
            <select value={seesInv} onChange={(e) => setSeesInv(Number(e.target.value))}>
              <option value={0}>No access</option>
              <option value={1}>Look only (see serials and photos)</option>
              <option value={2}>Add & edit buildings</option>
            </select>
          </label>
        )}
        {role === "driver" && (
          <>
            <label>Cell phone (texted at 6 PM if they haven't sent in that day's jobs)
              <input value={phone} inputMode="tel" placeholder="e.g. 256-555-0100" onChange={(e) => setPhone(e.target.value)} />
            </label>
            <label>Home (where their day starts and ends, for Suggest schedule)
              <input value={home} placeholder="e.g. Weaver, AL or a street address" onChange={(e) => setHome(e.target.value)} />
            </label>
            <label>Driver pay (the driver never sees this)</label>
            <div className="grid2">
              <label className="small">Hauls: New, Used, Shop Build, INV (%)
                <input value={haul} inputMode="decimal" placeholder="e.g. 25" onChange={(e) => setHaul(e.target.value.replace(/[^\d.]/g, ""))} />
              </label>
              <label className="small">Repos (%)
                <input value={repo} inputMode="decimal" placeholder="e.g. 35" onChange={(e) => setRepo(e.target.value.replace(/[^\d.]/g, ""))} />
              </label>
            </div>
            <p className="muted small">Percent of the NetSuite expense. Attempted repos and the $50 repo fuel charge pay nothing; escort fees aren't counted. Private moves pay the haul % of what the customer paid. Team hauls (two drivers): the pay is split in half and each driver gets their % of their half. If a customer paid to keep the building, the driver gets half of the $100.</p>
          </>
        )}
        <label>{person ? "New password (leave blank to keep)" : "Password (8+ characters)"}
          <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} required={!person} minLength={person ? undefined : 8} autoComplete="off" />
        </label>
        {!person && <p className="muted small">Give them this username and password. They can change the password later under My account.</p>}
        <ErrorText error={save.error} />
        <div className="row-end">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn pri" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
