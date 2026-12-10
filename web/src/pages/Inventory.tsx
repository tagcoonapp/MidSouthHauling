import { useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Me } from "../../../shared/domain";
import { INVENTORY_LOTS, lotName, matchesSearch, sizeFromTitle, needsPost, needsRelist, needsRemove, needsUpdate, RELIST_DAYS, soaImportPrompt, soaLinksPrompt, updatePrompt, type InventoryItem } from "../../../shared/inventory";
import { api } from "../api";
import { ErrorText, Modal } from "../components/bits";
import { fmtDateTime } from "../util";

interface SoaLink { label: string; url: string }
interface InvData { items: InventoryItem[]; wordpress: { ready: boolean; postType: string | null }; soaLinks: SoaLink[]; access: "edit" | "view" }
type View = "lots" | "update" | "delivered";

const usd = (c: number | null) => (c === null ? "" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }));
const usdc = (c: number | null) => (c === null ? "" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: c % 100 ? 2 : 0 }));

/** Cash (Sheds of Anniston) · down payment (Facebook price) · monthly. */
function SalesLine({ i }: { i: InventoryItem }) {
  return (
    <span className="inv-prices small">
      <span title="Cash price, from the sales price sheet. This is what Sheds of Anniston shows.">Cash <b>{i.priceCents === null ? "not set" : usd(i.priceCents)}</b></span>
      <span title="Facebook price is always the down payment for the width.">FB/down <b>{i.downCents === null ? "?" : usd(i.downCents)}</b></span>
      {i.monthlyCents !== null && <span title="(cash + $300 new / $150 used) ÷ 27">Monthly <b>{usdc(i.monthlyCents)}</b></span>}
    </span>
  );
}

function copy(text: string) { return navigator.clipboard?.writeText(text) ?? Promise.resolve(); }

/** On a phone, open the share sheet (text it to a customer); otherwise copy. Resolves "shared" or "copied". */
async function shareLink(url: string, title: string): Promise<"shared" | "copied" | ""> {
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ title, url }); return "shared"; } catch { return ""; }
  }
  await copy(url);
  return "copied";
}

function LinkButton({ url, title, label = "Send link" }: { url: string; title: string; label?: string }) {
  const [done, setDone] = useState("");
  return (
    <button className="btn small" onClick={(e) => { e.stopPropagation(); shareLink(url, title).then((r) => { setDone(r === "copied" ? "✓ Link copied" : ""); setTimeout(() => setDone(""), 2000); }); }}>
      {done || `🔗 ${label}`}
    </button>
  );
}

/** Upload photos 6 at a time (a building can have as many as Brett wants). */
async function uploadPhotos(itemId: string, files: FileList | File[]) {
  const all = Array.from(files);
  for (let n = 0; n < all.length; n += 6) {
    const fd = new FormData();
    all.slice(n, n + 6).forEach((f) => fd.append("photo", f));
    const res = await fetch(`/api/inventory/${itemId}/photos`, { method: "POST", body: fd, credentials: "same-origin" });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Upload failed.");
  }
}

function downloadPhotos(i: InventoryItem) {
  i.photos.forEach((p, n) => {
    const a = document.createElement("a");
    a.href = p.url;
    a.download = `${(i.serial || i.title || "building").replace(/[^\w-]+/g, "_")}-${n + 1}.jpg`;
    document.body.appendChild(a); a.click(); a.remove();
  });
}

/** Brett's lot inventory (Hollis, Piedmont, Glencoe, Anniston): listed on shedsofanniston.com and Facebook. */
export function InventoryPage({ me, mobile = false }: { me: Me; mobile?: boolean }) {
  const q = useQuery({ queryKey: ["inventory"], queryFn: () => api.get<InvData>("/inventory"), refetchInterval: 60_000 });
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") as View) || "lots";
  const setView = (v: View) => setParams(v === "lots" ? {} : { view: v }, { replace: true });
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [copied, setCopied] = useState("");
  const edit = q.data?.access === "edit";
  const items = q.data?.items ?? [];
  const needSerial = items.filter((i) => i.status === "available" && !i.serial).length;
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem("inv-collapsed") ?? "[]") as string[]); } catch { return new Set(); }
  });
  const toggle = (k: string) => {
    const next = new Set(collapsed);
    if (next.has(k)) next.delete(k); else next.add(k);
    setCollapsed(next);
    try { localStorage.setItem("inv-collapsed", JSON.stringify([...next])); } catch { /* private mode */ }
  };
  const lotKey = (label: string) => (label === "No lot picked" ? "" : INVENTORY_LOTS.find((l) => l.name === label)?.key ?? null);
  const missingPrice = items.filter((i) => i.status === "available" && i.condition === "new" && i.priceCents === null && i.sheetCents !== null).length;
  const counts = {
    lots: items.filter((i) => i.status === "available").length,
    update: items.filter(needsUpdate).length,
    delivered: items.filter((i) => i.status !== "available").length,
  };
  const list = useMemo(() => {
    return items
      .filter((i) => (view === "lots" ? i.status === "available" : view === "update" ? needsUpdate(i) : i.status !== "available"))
      .filter((i) => matchesSearch(i, lotName(i.lot), search));
  }, [items, view, search]);
  const groups = useMemo(() => {
    if (view === "update") {
      return ([
        ["New: post to SOA + FB draft", list.filter(needsPost)],
        ["Sold: delete from SOA + FB", list.filter(needsRemove)],
        [`Old FB listings (posted over ${RELIST_DAYS} days ago): redo as drafts`, list.filter((i) => needsRelist(i))],
      ] as const).filter(([, rows]) => rows.length > 0);
    }
    const order = [...INVENTORY_LOTS.map((l) => l.key as string), ""];
    const by = new Map<string, InventoryItem[]>();
    for (const i of list) {
      const k = order.includes(i.lot) ? i.lot : "";
      by.set(k, [...(by.get(k) ?? []), i]);
    }
    return order.filter((k) => by.has(k)).map((k) => [k ? lotName(k) : "No lot picked", by.get(k)!] as const);
  }, [list, view]);
  const doCopy = (label: string, text: string) => copy(text).then(() => { setCopied(label); setTimeout(() => setCopied(""), 2500); });
  const site = location.origin;

  return (
    <div className={mobile ? "inv-mobile" : ""}>
      <div className="top">
        <div>
          <h1>Inventory</h1>
          <div className="muted">Buildings on the Hollis, Piedmont, Glencoe and Anniston lots. As soon as a task with a building's serial comes in, it's marked sold and comes off the sites.</div>
        </div>
        {edit && <button className="btn pri" onClick={() => setAdding(true)}>+ Add building</button>}
      </div>

      {edit && !mobile && (
        <div className="card inv-tools">
          <div className="row-wrap" style={{ gap: 8 }}>
            <button className="btn small pri" onClick={() => doCopy("update", updatePrompt(site))}>📋 Prompt: update Sheds of Anniston + FB{counts.update ? ` (${counts.update} to do)` : ""}</button>
            <button className="btn small" onClick={() => doCopy("import", soaImportPrompt(site))}>📋 Prompt: copy listings in from Sheds of Anniston</button>
            <button className="btn small" onClick={() => doCopy("links", soaLinksPrompt(site))}>📋 Prompt: get Sheds of Anniston filter links</button>
            <button className="btn small" onClick={() => setImporting(!importing)}>📥 Copy in from Sheds of Anniston</button>
            {missingPrice > 0 && <FillPrices count={missingPrice} />}
          </div>
          {copied && <div className="ok-text small">Copied. Paste it into Claude in Chrome.</div>}
          {importing && <ImportBox onDone={() => setImporting(false)} />}
          <WordPressBox wp={q.data?.wordpress} />
        </div>
      )}

      {edit && <TagTray items={items} />}
      {q.data && (edit || q.data.soaLinks.length > 0) && <SoaLinksBox links={q.data.soaLinks} edit={edit} />}

      <div className="row-wrap inv-views">
        {([["lots", "On the lots"], ["update", "To update"], ["delivered", "Sold & delivered"]] as const).map(([k, l]) => (
          (k === "lots" || edit) && <button key={k} className={`driver-filter${view === k ? " on" : ""}${k === "update" && counts.update ? " alert" : ""}`} onClick={() => setView(k)}>{l} ({counts[k]})</button>
        ))}
        <input className="inv-search" type="search" placeholder="Search: 10x16, used, repo, cabin, Hollis, serial…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {needSerial > 0 && view === "lots" && (
          <button className={`driver-filter${search === "no serial" ? " on" : ""}`} onClick={() => setSearch(search === "no serial" ? "" : "no serial")}>Needs serial ({needSerial})</button>
        )}
      </div>

      <ErrorText error={q.error} />
      {q.isLoading && <div className="muted">Loading…</div>}
      {q.data && list.length === 0 && (
        <div className="card empty-state">
          {view === "lots" ? (edit ? "No buildings yet. Add one, or copy your listings in from Sheds of Anniston." : "No buildings on the lots.") : view === "update" ? "Nothing to update. Everything's posted, deleted and fresh." : "Nothing sold yet."}
        </div>
      )}
      {groups.map(([lot, rows]) => (
        <section key={lot} className="inv-group">
          <h2 className="inv-lot">
            <button className="inv-lot-btn" onClick={() => toggle(lot)} aria-expanded={!collapsed.has(lot) || !!search.trim()}>
              <span className="inv-caret">{collapsed.has(lot) && !search.trim() ? "▸" : "▾"}</span> {lot} <span className="muted">({rows.length})</span>
            </button>
          </h2>
          {edit && view === "lots" && lotKey(lot) !== null && <UploadTags lot={lotKey(lot)!} label={lot} />}
          {(!collapsed.has(lot) || !!search.trim()) && (
            <div className="inv-list">
              {rows.map((i) => <ItemCard key={i.id} item={i} edit={edit} wpReady={!!q.data?.wordpress.ready} />)}
            </div>
          )}
        </section>
      ))}
      {adding && <AddBuilding onClose={() => setAdding(false)} />}
      {me.inventory === "view" && <div className="muted small mt">You can look but not change anything here.</div>}
    </div>
  );
}

function Pill({ kind, children }: { kind: "ok" | "warn" | "mute" | "bad"; children: React.ReactNode }) {
  return <span className={`pill inv-${kind}`}>{children}</span>;
}

function soaPill(i: InventoryItem) {
  if (i.soaStatus === "posted") return <Pill kind="ok">On Sheds of Anniston</Pill>;
  if (i.soaStatus === "remove") return <Pill kind="bad">Delete from SOA</Pill>;
  if (i.soaStatus === "removed") return <Pill kind="mute">Off SOA</Pill>;
  return i.status === "available" ? <Pill kind="warn">Needs SOA</Pill> : null;
}
function fbPill(i: InventoryItem) {
  if (i.status !== "available" && i.fbStatus !== "none") return <Pill kind="bad">Delete from FB</Pill>;
  if (i.fbStatus === "draft") return <Pill kind="warn">FB draft: ready for you to post</Pill>;
  if (needsRelist(i)) return <Pill kind="bad">Redo FB listing</Pill>;
  if (i.fbStatus === "posted") return <Pill kind="ok">On FB</Pill>;
  return i.status === "available" ? <Pill kind="warn">Needs FB draft</Pill> : null;
}

function ItemCard({ item: i, edit, wpReady }: { item: InventoryItem; edit: boolean; wpReady: boolean }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className={`card inv-card${i.status !== "available" ? " gone" : ""}`}>
      <button className="inv-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        {i.photos[0] ? <img src={i.photos[0].url} alt="" loading="lazy" /> : <span className="inv-noimg">📷</span>}
        <span className="inv-main">
          <span className="inv-serial">{i.serial || <span className="muted">No serial yet</span>}</span>
          <span className="small">{[i.condition === "used" ? "Used" : "New", i.size, lotName(i.lot)].filter(Boolean).join(" · ")}</span>
          <SalesLine i={i} />
          {i.title && <span className="small muted inv-title">{i.title}</span>}
          <span className="row-wrap" style={{ gap: 4 }}>
            {i.status === "sold" && <Pill kind="mute">Sold · task for {i.deliveredCustomer ?? "a customer"}</Pill>}
            {i.status === "delivered" && <Pill kind="mute">Delivered{i.deliveredCustomer ? ` · ${i.deliveredCustomer}` : ""}</Pill>}
            {i.status === "archived" && <Pill kind="mute">Archived</Pill>}
            {soaPill(i)}{fbPill(i)}
            <span className="small muted">{i.photos.length} photo{i.photos.length === 1 ? "" : "s"}</span>
          </span>
        </span>
      </button>
      <div className="inv-copy">
        {i.serial && <button className="btn small" onClick={() => copy(i.serial).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? "✓ Copied" : "Copy serial"}</button>}
        {!i.serial && edit && <ScanSerial itemId={i.id} />}
        {i.soaUrl && i.status === "available" && <LinkButton url={i.soaUrl} title={i.title || `${i.size} building`} />}
      </div>
      {open && <ItemDetail item={i} edit={edit} wpReady={wpReady} />}
    </div>
  );
}

function ItemDetail({ item: i, edit, wpReady }: { item: InventoryItem; edit: boolean; wpReady: boolean }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["inventory"] });
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => api.patch(`/inventory/${i.id}`, b), onSuccess: refresh });
  const write = useMutation({ mutationFn: () => api.post(`/inventory/${i.id}/write`), onSuccess: refresh });
  const takeDown = useMutation({ mutationFn: () => api.post<{ result: string }>(`/inventory/${i.id}/take-down`), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api.del(`/inventory/${i.id}`), onSuccess: refresh });
  const delPhoto = useMutation({ mutationFn: (pid: string) => api.del(`/inventory/photos/${pid}`), onSuccess: refresh });
  const untag = useMutation({
    mutationFn: (tagId: string) => api.patch(`/inventory/tags/${tagId}`, { itemId: null }),
    onSuccess: () => { refresh(); qc.invalidateQueries({ queryKey: ["inventory-tags"] }); },
  });
  const cover = useMutation({ mutationFn: (pid: string) => api.post(`/inventory/photos/${pid}/cover`), onSuccess: refresh });
  const file = useRef<HTMLInputElement>(null);
  const replaceFile = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: async ({ files, replace }: { files: FileList; replace: boolean }) => {
      const old = i.photos.map((p) => p.id);
      await uploadPhotos(i.id, files);
      // Only after every new photo is safely up, drop the old ones.
      if (replace && old.length) await api.post(`/inventory/${i.id}/photos/delete`, { ids: old });
    },
    onSettled: refresh,
  });
  const [f, setF] = useState({ serial: i.serial, price: i.priceCents === null ? "" : String(i.priceCents / 100), details: i.details, title: i.title, description: i.description, soaUrl: i.soaUrl });
  const field = (k: keyof typeof f, label: string, opts: { area?: boolean; rows?: number; placeholder?: string } = {}) => {
    const orig = k === "price" ? (i.priceCents === null ? "" : String(i.priceCents / 100)) : (i[k as keyof InventoryItem] as string);
    const props = {
      value: f[k], disabled: !edit, placeholder: opts.placeholder,
      onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }),
      onBlur: () => { if (f[k] !== orig) patch.mutate({ [k]: f[k] }); },
    };
    return <label>{label}{opts.area ? <textarea rows={opts.rows ?? 3} {...props} /> : <input {...props} />}</label>;
  };
  const err = patch.error || write.error || takeDown.error || del.error || delPhoto.error || upload.error || cover.error;

  return (
    <div className="inv-detail">
      <div className="inv-photos">
        {i.photos.map((p, n) => (
          <div key={p.id} className="inv-photo">
            <a href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt="" loading="lazy" /></a>
            {edit && <button className="icon-btn" aria-label="Delete photo" onClick={() => { if (confirm("Delete this photo?")) delPhoto.mutate(p.id); }}>✕</button>}
            {edit && n > 0 && <button className="inv-cover" onClick={() => cover.mutate(p.id)} title="Make this the first photo">★ First</button>}
          </div>
        ))}
        {edit && (
          <button className="inv-add-photo" onClick={() => file.current?.click()} disabled={upload.isPending}>{upload.isPending ? "Uploading…" : "＋ Add photos"}</button>
        )}
        <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) upload.mutate({ files: e.target.files, replace: false }); e.target.value = ""; }} />
        <input ref={replaceFile} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) upload.mutate({ files: e.target.files, replace: true }); e.target.value = ""; }} />
      </div>
      <div className="row-wrap" style={{ gap: 6 }}>
        {edit && i.photos.length > 0 && (
          <button className="btn small" disabled={upload.isPending} onClick={() => { if (confirm(`Pick the new photos. Once they're uploaded, the ${i.photos.length} old photo${i.photos.length === 1 ? "" : "s"} will be deleted.`)) replaceFile.current?.click(); }}>
            🔄 Replace all photos
          </button>
        )}
        {i.photos.length > 0 && <button className="btn small" onClick={() => downloadPhotos(i)}>⬇ Download photos</button>}
        {i.soaUrl && <LinkButton url={i.soaUrl} title={i.title || "Building"} label="Send Sheds of Anniston link" />}
      </div>

      <div className="form grid2 mt">
        <div>
          {field("serial", "Serial #")}
          {i.tag && (
            <div className="inv-tag mt-xs">
              <a href={i.tag.url} target="_blank" rel="noreferrer"><img src={i.tag.url} alt="Serial tag" loading="lazy" /></a>
              <span className="small muted">Serial tag picture (private, never posted)</span>
              {edit && <button className="btn small" onClick={() => { if (confirm("Take this serial off this building and put the tag picture back in Serial tags to sort?")) untag.mutate(i.tag!.id); }}>Not this building</button>}
            </div>
          )}
          {edit && <div className="mt-xs"><ScanSerial itemId={i.id} label={i.serial ? "📷 Rescan serial tag" : "📷 Scan serial tag"} /></div>}
        </div>
        <label>Lot
          <select value={i.lot} disabled={!edit} onChange={(e) => patch.mutate({ lot: e.target.value })}>
            <option value="">Pick a lot</option>
            {INVENTORY_LOTS.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
          </select>
        </label>
        {field("price", "Cash price ($), from the sales price sheet", { placeholder: "e.g. 8995" })}
        <label>New or used
          <select value={i.condition} disabled={!edit} onChange={(e) => patch.mutate({ condition: e.target.value })}>
            <option value="new">New</option>
            <option value="used">Used</option>
          </select>
        </label>
        {edit && i.condition === "new" && i.sheetCents !== null && i.sheetCents !== i.priceCents && (
          <div className="small" style={{ gridColumn: "1 / -1" }}>
            Retail sheet price for this building new: <b>{usd(i.sheetCents)}</b>{" "}
            <button className="btn small" onClick={() => { setF({ ...f, price: String(i.sheetCents! / 100) }); patch.mutate({ price: i.sheetCents! / 100 }); }}>Use sheet price</button>
          </div>
        )}
        {i.condition === "new" && i.sheetCents === null && i.priceCents === null && (
          <div className="small muted" style={{ gridColumn: "1 / -1" }}>This style/size isn't on the retail sheet, so type the cash price.</div>
        )}
        <div className="inv-calc">
          <div><span className="muted small">Facebook price (down payment)</span><b>{i.downCents === null ? "Width not on the list" : usd(i.downCents)}</b></div>
          <div><span className="muted small">Monthly (cash + {i.condition === "used" ? "$150" : "$300"}) ÷ 27</span><b>{i.monthlyCents === null ? "Needs a cash price" : `${usdc(i.monthlyCents)}/mo`}</b></div>
        </div>
        {field("soaUrl", "Sheds of Anniston link", { placeholder: "https://shedsofanniston.com/…" })}
      </div>
      <div className="form mt">
        {field("details", "Details for the listing (color, roof, options…)", { area: true, rows: 2 })}
        <div className="row"><b>Listing</b>{edit && <button className="btn small" disabled={write.isPending} onClick={() => write.mutate()}>{write.isPending ? "Claude is writing…" : "✨ Write listing with Claude"}</button>}</div>
        {field("title", "Title")}
        {field("description", "Description", { area: true, rows: 8 })}
        {i.title && <button className="btn small" style={{ justifySelf: "start" }} onClick={() => copy(`${i.title}\n\n${i.description}`)}>Copy title + description</button>}
      </div>

      {i.soaError && <div className="err-inline small mt">Sheds of Anniston: {i.soaError}</div>}
      {i.deliveredAt && <div className="small muted mt">Left the lot {fmtDateTime(i.deliveredAt)}{i.deliveredCustomer ? ` (${i.deliveredCustomer})` : ""}.</div>}

      {edit && (
        <div className="row-wrap mt" style={{ gap: 6 }}>
          {i.soaStatus !== "posted" && i.status === "available" && <button className="btn small" onClick={() => patch.mutate({ soaStatus: "posted" })}>✓ On Sheds of Anniston</button>}
          {i.fbStatus === "none" && i.status === "available" && <button className="btn small" onClick={() => patch.mutate({ fbStatus: "draft" })}>✓ FB draft saved</button>}
          {i.fbStatus === "draft" && i.status === "available" && <button className="btn small" onClick={() => patch.mutate({ fbStatus: "posted" })}>✓ I posted it on FB</button>}
          {needsRelist(i) && <button className="btn small" onClick={() => patch.mutate({ fbStatus: "draft" })}>✓ FB draft saved</button>}
          {needsRemove(i) && <button className="btn small pri" onClick={() => patch.mutate({ soaStatus: i.soaStatus === "remove" ? "removed" : i.soaStatus, fbStatus: "none" })}>✓ Deleted everywhere</button>}
          {i.soaStatus === "remove" && wpReady && <button className="btn small" disabled={takeDown.isPending} onClick={() => takeDown.mutate()}>{takeDown.isPending ? "Deleting…" : "Delete from SOA now"}</button>}
          {i.status === "available" && <button className="btn small" onClick={() => { if (confirm("Mark this building as gone from the lot?")) patch.mutate({ status: "delivered", soaStatus: i.soaStatus === "posted" ? "remove" : i.soaStatus }); }}>Mark gone</button>}
          {i.status !== "available" && <button className="btn small" onClick={() => patch.mutate({ status: "available" })}>Back on the lot</button>}
          {i.status === "delivered" && !needsRemove(i) && <button className="btn small" onClick={() => patch.mutate({ status: "archived" })}>Archive</button>}
          <button className="btn small danger" onClick={() => { if (confirm("Delete this building and its photos?")) del.mutate(); }}>Delete</button>
        </div>
      )}
      {takeDown.data && takeDown.data.result !== "removed" && <div className="err-inline small mt">{takeDown.data.result}</div>}
      <ErrorText error={err} />
    </div>
  );
}

function AddBuilding({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ serial: "", lot: "", price: "", details: "", condition: "new" });
  const [files, setFiles] = useState<FileList | null>(null);
  const add = useMutation({
    mutationFn: async () => {
      const item = await api.post<InventoryItem>("/inventory", f);
      if (files?.length) await uploadPhotos(item.id, files);
      return item;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inventory"] }); onClose(); },
  });
  return (
    <Modal title="Add a building" onClose={onClose}>
        <form className="form" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <label>Serial #<input value={f.serial} onChange={(e) => setF({ ...f, serial: e.target.value })} autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="from the building tag" autoFocus /></label>
          <label>Lot
            <select value={f.lot} onChange={(e) => setF({ ...f, lot: e.target.value })} required>
              <option value="">Pick a lot</option>
              {INVENTORY_LOTS.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
            </select>
          </label>
          <label>New or used
            <select value={f.condition} onChange={(e) => setF({ ...f, condition: e.target.value })}>
              <option value="new">New</option>
              <option value="used">Used</option>
            </select>
          </label>
          <label>Cash price ($){f.condition === "new" ? " (blank = retail sheet price)" : ""}<input inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} placeholder={f.condition === "new" ? "filled from the retail sheet" : "used: type the price"} /></label>
          <label>Details (color, roof, options…)<textarea rows={2} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} /></label>
          <label>Photos<input type="file" accept="image/*" multiple onChange={(e) => setFiles(e.target.files)} /></label>
          {files?.length ? <div className="small muted">{files.length} photo{files.length === 1 ? "" : "s"} picked</div> : null}
          <button className="btn pri" disabled={add.isPending}>{add.isPending ? "Saving…" : "Add building"}</button>
          <ErrorText error={add.error} />
        </form>
    </Modal>
  );
}

function ImportBox({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const imp = useMutation({
    mutationFn: () => api.post<{ added: number; skipped: number; photosComing: number }>("/inventory/import", { text }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inventory"] }); setTimeout(() => qc.invalidateQueries({ queryKey: ["inventory"] }), 15_000); },
  });
  return (
    <div className="form mt">
      <label>Paste the list from Claude in Chrome<textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder='[{"title":"…","price":8995,"serial":"…","lot":"hollis","url":"…","photoUrls":["…"]}]' /></label>
      <div className="row-wrap" style={{ gap: 8 }}>
        <button className="btn pri small" disabled={imp.isPending || !text.trim()} onClick={() => imp.mutate()}>{imp.isPending ? "Adding…" : "Add to inventory"}</button>
        <button className="btn small" onClick={onDone}>Close</button>
      </div>
      {imp.data && <div className="ok-text small">Added {imp.data.added}, skipped {imp.data.skipped} already there.{imp.data.photosComing ? ` ${imp.data.photosComing} photos are downloading; they'll show up in a minute.` : ""}</div>}
      <ErrorText error={imp.error} />
    </div>
  );
}

function WordPressBox({ wp }: { wp: InvData["wordpress"] | undefined }) {
  const qc = useQueryClient();
  const [show, setShow] = useState(false);
  const types = useQuery({ queryKey: ["wp-types"], queryFn: () => api.get<{ types: { name: string; restBase: string; count?: number }[] }>("/inventory/wordpress/types"), enabled: show && !!wp?.ready, retry: false });
  const save = useMutation({ mutationFn: (postType: string) => api.put("/inventory/wordpress", { postType }), onSuccess: () => qc.invalidateQueries({ queryKey: ["inventory"] }) });
  if (!wp) return null;
  return (
    <div className="inv-wp">
      <span className="small">
        <b>Automatic take-down:</b>{" "}
        {!wp.ready ? "WordPress isn't connected yet, so delivered buildings wait in To update for Claude in Chrome to delete."
          : wp.postType ? <>on. Delivered buildings are moved to Trash on Sheds of Anniston (listing type “{wp.postType}”).</>
          : "WordPress is connected. Pick which listing type holds your buildings."}
      </span>
      {wp.ready && <button className="btn small" onClick={() => setShow(!show)}>{show ? "Hide" : wp.postType ? "Change listing type" : "Pick listing type"}</button>}
      {show && (
        <div className="row-wrap mt" style={{ gap: 6 }}>
          {types.isLoading && <span className="muted small">Asking WordPress…</span>}
          {types.data?.types.map((t) => (
            <button key={t.restBase} className={`driver-filter${wp.postType === t.restBase ? " on" : ""}`} onClick={() => save.mutate(t.restBase)}>
              {t.name}{t.count !== undefined ? ` (${t.count})` : ""}
            </button>
          ))}
          <ErrorText error={types.error || save.error} />
        </div>
      )}
    </div>
  );
}

/** Links to shedsofanniston.com with a filter already picked (one lot, one style…) to text customers. */
function SoaLinksBox({ links, edit }: { links: SoaLink[]; edit: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [rows, setRows] = useState<SoaLink[]>([]);
  const save = useMutation({
    mutationFn: () => api.put("/inventory/soa-links", { links: rows }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inventory"] }); setEditing(false); },
  });
  const start = () => {
    setRows(links.length ? links : INVENTORY_LOTS.map((l) => ({ label: `${l.name} lot`, url: "" })));
    setEditing(true);
  };
  return (
    <div className="card inv-links">
      <div className="row">
        <b>Sheds of Anniston links</b>
        {edit && !editing && <button className="btn small" onClick={start}>Edit links</button>}
      </div>
      {!editing && (links.length ? (
        <div className="row-wrap" style={{ gap: 6 }}>
          {links.filter((l) => l.url).map((l) => <LinkButton key={l.label + l.url} url={l.url} title={l.label} label={l.label} />)}
        </div>
      ) : <div className="small muted">No links yet. Use “Prompt: get Sheds of Anniston filter links” in Claude in Chrome, or add them here.</div>)}
      {editing && (
        <div className="form">
          {rows.map((r, n) => (
            <div key={n} className="inv-link-row">
              <input placeholder="Label, e.g. Glencoe lot" value={r.label} onChange={(e) => setRows(rows.map((x, m) => (m === n ? { ...x, label: e.target.value } : x)))} />
              <input placeholder="https://shedsofanniston.com/…" value={r.url} onChange={(e) => setRows(rows.map((x, m) => (m === n ? { ...x, url: e.target.value } : x)))} />
              <button className="icon-btn" aria-label="Remove link" onClick={() => setRows(rows.filter((_, m) => m !== n))}>✕</button>
            </div>
          ))}
          <div className="row-wrap" style={{ gap: 6 }}>
            <button className="btn small" onClick={() => setRows([...rows, { label: "", url: "" }])}>+ Add a link</button>
            <button className="btn small pri" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save"}</button>
            <button className="btn small" onClick={() => setEditing(false)}>Cancel</button>
          </div>
          <ErrorText error={save.error} />
        </div>
      )}
    </div>
  );
}

function FillPrices({ count }: { count: number }) {
  const qc = useQueryClient();
  const fill = useMutation({ mutationFn: () => api.post<{ filled: number }>("/inventory/fill-sheet-prices"), onSuccess: () => qc.invalidateQueries({ queryKey: ["inventory"] }) });
  return <button className="btn small" disabled={fill.isPending} onClick={() => fill.mutate()}>💲 Fill {count} missing price{count === 1 ? "" : "s"} from the retail sheet</button>;
}

/** Take a picture of the serial tag; Claude reads it and saves it on the building. */
function ScanSerial({ itemId, label = "📷 Scan serial tag" }: { itemId: string; label?: string }) {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const scan = useMutation({
    mutationFn: async (f: File) => {
      const body = await postTag(f, { itemId });
      if (!body.assignedTo) throw new Error(body.note || body.tag?.error || "Couldn't read it. It's saved in Serial tags to sort.");
      return { serial: body.tag!.serial, confident: body.tag!.confident };
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: ["inventory"] }); qc.invalidateQueries({ queryKey: ["inventory-tags"] }); },
  });
  return (
    <span className="inv-scan" onClick={(e) => e.stopPropagation()}>
      <button className="btn small pri" disabled={scan.isPending} onClick={() => file.current?.click()}>{scan.isPending ? "Reading…" : label}</button>
      <input ref={file} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) scan.mutate(f); e.target.value = ""; }} />
      {scan.data?.serial && <span className="small ok-text">Saved {scan.data.serial}{scan.data.confident ? "" : ". Check it, it was hard to read"}</span>}
      {scan.error && <span className="small err-inline">{(scan.error as Error).message}</span>}
    </span>
  );
}

interface TagData { id: string; serial: string; confident: boolean; lot: string; itemId: string | null; error: string; photoUrl: string; createdAt: string }

/** Pick all the serial tag pictures for a lot at once; each is read and put on the matching building. */
function UploadTags({ lot, label }: { lot: string; label: string }) {
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; matched: number; tray: number; errors: string[] } | null>(null);
  const run = async (files: File[]) => {
    const p = { done: 0, total: files.length, matched: 0, tray: 0, errors: [] as string[] };
    setProgress({ ...p });
    for (const f of files) {
      try {
        const body = await postTag(f, { lot });
        if (body.assignedTo) p.matched++; else p.tray++;
      } catch (e) { p.errors.push(e instanceof Error ? e.message : String(e)); }
      p.done++;
      setProgress({ ...p, errors: [...p.errors] });
      qc.invalidateQueries({ queryKey: ["inventory-tags"] });
    }
    qc.invalidateQueries({ queryKey: ["inventory"] });
    qc.invalidateQueries({ queryKey: ["inventory-tags"] });
  };
  const busy = progress !== null && progress.done < progress.total;
  return (
    <div className="inv-upload-tags">
      <button className="btn small" disabled={busy} onClick={() => file.current?.click()}>📷 Upload serial tags{lot ? ` for ${label}` : ""}</button>
      <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.length) void run(fs); e.target.value = ""; }} />
      {progress && (
        <span className="small">
          {busy ? `Reading ${progress.done + 1} of ${progress.total}…` : `Done: ${progress.matched} put on buildings`}
          {progress.tray ? `, ${progress.tray} waiting in Serial tags to sort (top of the page)` : ""}
          {progress.errors.length ? `, ${progress.errors.length} didn't upload` : ""}
        </span>
      )}
      {progress?.errors.map((e, n) => <div key={n} className="small err-inline">{e}</div>)}
    </div>
  );
}

/** Tag pictures that couldn't be matched to one building: pick which building each belongs to. */
function TagTray({ items }: { items: InventoryItem[] }) {
  const q = useQuery({ queryKey: ["inventory-tags"], queryFn: () => api.get<{ tags: TagData[] }>("/inventory/tags") });
  const tags = q.data?.tags ?? [];
  if (!tags.length) return null;
  return (
    <div className="card inv-tray">
      <b>Serial tags to sort ({tags.length})</b>
      <div className="small muted">These didn't match exactly one building. Check the serial, then pick the building. The pictures stay private.</div>
      {tags.map((t) => <TrayTag key={t.id} tag={t} items={items} />)}
    </div>
  );
}

function TrayTag({ tag, items }: { tag: TagData; items: InventoryItem[] }) {
  const qc = useQueryClient();
  const [serial, setSerial] = useState(tag.serial);
  const size = (serial.match(/-(\d{3,4})(?:-|$)/)?.[1] ?? "");
  const sizeKey = size ? (size.length === 4 ? `${Number(size.slice(0, 2))}x${Number(size.slice(2))}` : `${size[0]}x${Number(size.slice(1))}`) : "";
  const open = items.filter((i) => i.status === "available" && !i.serial);
  const sameSize = (i: InventoryItem) => !!sizeKey && (sizeFromTitle(i.title) === sizeKey || i.size.endsWith(sizeKey));
  const ranked = [...open].sort((a, b) => Number(sameSize(b)) - Number(sameSize(a)) || Number(b.lot === tag.lot) - Number(a.lot === tag.lot));
  const [pick, setPick] = useState("");
  const done = () => { qc.invalidateQueries({ queryKey: ["inventory-tags"] }); qc.invalidateQueries({ queryKey: ["inventory"] }); };
  const assign = useMutation({ mutationFn: () => api.patch(`/inventory/tags/${tag.id}`, { itemId: pick, serial }), onSuccess: done });
  const del = useMutation({ mutationFn: () => api.del(`/inventory/tags/${tag.id}`), onSuccess: done });
  return (
    <div className="inv-tray-row">
      <a href={tag.photoUrl} target="_blank" rel="noreferrer"><img src={tag.photoUrl} alt="Serial tag" loading="lazy" /></a>
      <div className="form">
        <label>Serial{!tag.confident && tag.serial ? " (hard to read, check it)" : ""}
          <input value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} placeholder={tag.error || "Type it from the picture"} autoCapitalize="characters" spellCheck={false} />
        </label>
        <label>Which building?
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Pick a building with no serial</option>
            {ranked.map((i) => (
              <option key={i.id} value={i.id}>{sameSize(i) ? "★ " : ""}{lotName(i.lot) || "No lot"} · {i.title || i.size || "Untitled"}</option>
            ))}
          </select>
        </label>
        <div className="row-wrap" style={{ gap: 6 }}>
          <button className="btn small pri" disabled={!pick || !serial || assign.isPending} onClick={() => assign.mutate()}>Put on building</button>
          <button className="btn small danger" onClick={() => { if (confirm("Delete this tag picture?")) del.mutate(); }}>Delete</button>
        </div>
        <ErrorText error={assign.error || del.error} />
      </div>
    </div>
  );
}

/** Phones hand over HEIC or huge pictures: redraw as a JPEG (max 2000px) so the serial reader can always open it. */
async function toJpeg(file: File): Promise<File> {
  const draw = (src: CanvasImageSource, w: number, h: number) => {
    const scale = Math.min(1, 2000 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext("2d")!.drawImage(src, 0, 0, canvas.width, canvas.height);
    return new Promise<File>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(new File([b], "tag.jpg", { type: "image/jpeg" })) : reject(new Error("no blob"))), "image/jpeg", 0.88));
  };
  try {
    const bmp = await createImageBitmap(file);
    return await draw(bmp, bmp.width, bmp.height);
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
      return await draw(img, img.naturalWidth, img.naturalHeight);
    } catch {
      if (["image/jpeg", "image/png", "image/webp"].includes(file.type)) return file;
      throw new Error(`Couldn't open ${file.name || "this picture"} (${file.type || "unknown type"}). Try taking it with the Scan button, or set iPhone Settings > Camera > Formats > Most Compatible.`);
    } finally { URL.revokeObjectURL(url); }
  }
}

async function postTag(f: File, extra: Record<string, string>) {
  const fd = new FormData();
  fd.append("photo", await toJpeg(f));
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  const res = await fetch("/api/inventory/tags", { method: "POST", body: fd, credentials: "same-origin" });
  const body = (await res.json().catch(() => ({}))) as { error?: string; note?: string; tag?: TagData; assignedTo?: string | null };
  if (!res.ok) throw new Error(body.error ?? `Upload failed (${res.status}).`);
  return body;
}
