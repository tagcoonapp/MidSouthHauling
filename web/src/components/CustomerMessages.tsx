import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CustomerMessage } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "./bits";
import { fmtDateTime } from "../util";

interface Sample { subject: string; text: string; sms: string }
interface NotifyState {
  email: { on: boolean; ready: boolean; from: string; replyTo: string };
  sms: { on: boolean; ready: boolean; from: string | null };
  officePhone: string;
  samples: { delivery: Sample; shopBuild: Sample; privateMove: Sample };
}

const CH = { email: "📧 Email", sms: "💬 Text" } as const;

function MessageRow({ m, showJob }: { m: CustomerMessage; showJob?: boolean }) {
  return (
    <div className="cm-row">
      <span className={`pill ${m.status === "sent" ? "cm-sent" : "cm-failed"}`}>{CH[m.channel]} {m.status === "sent" ? "sent" : "failed"}</span>
      <span className="small">
        {showJob && (m.customerName ? <b>{m.customerName} · </b> : m.detail === "test" ? <b>Test · </b> : null)}
        {m.to} · {fmtDateTime(m.createdAt)}{m.sentByName ? ` · by ${m.sentByName}` : " · automatic"}
        {m.status === "failed" && m.detail && m.detail !== "test" && <span className="err-inline"> · {m.detail}</span>}
      </span>
    </div>
  );
}

/** On the job drawer: what was sent to this customer, and a Send button. */
export function JobMessages({ jobId }: { jobId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["job-messages", jobId], queryFn: () => api.get<{ emailReady: boolean; smsReady: boolean; messages: CustomerMessage[] }>(`/notify/jobs/${jobId}`) });
  const send = useMutation({
    mutationFn: () => api.post<{ email: string; sms: string }>(`/notify/jobs/${jobId}/send`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["job-messages", jobId] }),
  });
  if (!q.data) return null;
  const ready = q.data.emailReady || q.data.smsReady;
  const sent = q.data.messages.some((m) => m.status === "sent");
  return (
    <section className="drawer-sec">
      <div className="row"><h3 style={{ margin: 0 }}>📨 Customer messages</h3>
        {ready && <button className="btn small" disabled={send.isPending} onClick={() => { if (!sent || confirm("This customer was already messaged. Send it again?")) send.mutate(); }}>{send.isPending ? "Sending…" : sent ? "Send again" : "Send \"we got your order\""}</button>}
      </div>
      {!ready && <div className="muted small mt">Email and texting aren't set up yet. See Customer msgs.</div>}
      {ready && q.data.messages.length === 0 && <div className="muted small mt">Nothing sent to this customer yet.</div>}
      {q.data.messages.map((m) => <MessageRow key={m.id} m={m} />)}
      {send.data && <div className="small mt">Email: {send.data.email} · Text: {send.data.sms}</div>}
      <ErrorText error={send.error} />
    </section>
  );
}

function Toggle({ label, on, ready, help, onChange, busy }: { label: string; on: boolean; ready: boolean; help: string; onChange: (v: boolean) => void; busy: boolean }) {
  return (
    <div className="card cm-toggle">
      <label className="row" style={{ gap: 10, alignItems: "center" }}>
        <input type="checkbox" checked={on} disabled={!ready || busy} onChange={(e) => onChange(e.target.checked)} />
        <b>{label}</b>
        <span className={`pill ${on ? "cm-sent" : ""}`}>{!ready ? "Not set up" : on ? "On" : "Off"}</span>
      </label>
      <div className="small muted mt">{help}</div>
    </div>
  );
}

/** Office page: switches, wording, test sends, and everything sent. */
export function CustomerMessagesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notify"], queryFn: () => api.get<NotifyState>("/notify"), refetchInterval: 60_000 });
  const save = useMutation({ mutationFn: (b: { email?: boolean; sms?: boolean }) => api.put("/notify", b), onSuccess: () => qc.invalidateQueries({ queryKey: ["notify"] }) });
  const [testTo, setTestTo] = useState({ email: "", sms: "" });
  const test = useMutation({ mutationFn: (b: { channel: "email" | "sms"; to: string }) => api.post<{ ok: boolean; to: string }>("/notify/test", b) });
  const [showSample, setShowSample] = useState(false);
  const [sample, setSample] = useState<"delivery" | "shopBuild" | "privateMove">("delivery");
  const d = q.data;

  return (
    <div className="cm-page">
      <div className="top">
        <div><h1>Customer messages</h1><div className="muted">When we get a customer's task, they get a "we got your order" email and text. Repos and INV hauls never get one.</div></div>
      </div>
      {q.isLoading && <div className="muted">Loading…</div>}
      <ErrorText error={q.error || save.error} />
      {d && (
        <>
          <div className="cm-grid">
            <Toggle label="Email customers" on={d.email.on} ready={d.email.ready} busy={save.isPending} onChange={(v) => save.mutate({ email: v })}
              help={d.email.ready ? `Sent from ${d.email.from} to the customer email on the job. Replies go to ${d.email.replyTo}.` : `Needs midsouthsheds.com set up for sending in Cloudflare (Email Service → Email Sending).`} />
            <Toggle label="Text customers" on={d.sms.on} ready={d.sms.ready} busy={save.isPending} onChange={(v) => save.mutate({ sms: v })}
              help={d.sms.ready ? `Sent from ${d.sms.from} to the phone on the job. Customers can reply STOP.` : "Needs a Twilio number. Add it in Cloudflare and this switch turns on."} />
          </div>

          <BulkEmail />

          <div className="card mt">
            <div className="row-wrap" style={{ gap: 6 }}>
              <b style={{ marginRight: 8 }}>What customers get</b>
              {showSample && ([["delivery", "New / Used"], ["shopBuild", "Shop build"], ["privateMove", "Private move"]] as const).map(([k, l]) => (
                <button key={k} className={`driver-filter${sample === k ? " on" : ""}`} onClick={() => setSample(k)}>{l}</button>
              ))}
              <button className="btn small" style={{ marginLeft: "auto" }} onClick={() => setShowSample(!showSample)}>{showSample ? "Hide" : "Show the messages"}</button>
            </div>
            {showSample && <div className="cm-samples mt">
              <div><div className="small muted">📧 Email · {d.samples[sample].subject}</div><pre className="cm-pre">{d.samples[sample].text}</pre></div>
              <div><div className="small muted">💬 Text</div><pre className="cm-pre">{d.samples[sample].sms}</pre></div>
            </div>}
          </div>

          {(d.email.ready || d.sms.ready) && (
            <div className="card mt">
              <b>Send yourself a test</b>
              <div className="row-wrap mt cm-test" style={{ gap: 8 }}>
                {d.email.ready && <>
                  <input placeholder="you@example.com" value={testTo.email} onChange={(e) => setTestTo({ ...testTo, email: e.target.value })} />
                  <button className="btn small" disabled={test.isPending} onClick={() => test.mutate({ channel: "email", to: testTo.email })}>Test email</button>
                </>}
                {d.sms.ready && <>
                  <input placeholder="(256) 555-0123" value={testTo.sms} onChange={(e) => setTestTo({ ...testTo, sms: e.target.value })} />
                  <button className="btn small" disabled={test.isPending} onClick={() => test.mutate({ channel: "sms", to: testTo.sms })}>Test text</button>
                </>}
              </div>
              {test.isSuccess && <div className="ok-text small mt">Sent to {test.data.to}.</div>}
              <ErrorText error={test.error} />
            </div>
          )}

          <SentLog />
        </>
      )}
    </div>
  );
}

/** Every email and text sent, searchable. Click one to read exactly what was sent. */
function SentLog() {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [channel, setChannel] = useState<"" | "email" | "sms">("");
  const [status, setStatus] = useState<"" | "sent" | "failed">("");
  const [pages, setPages] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => { setQ(text.trim()); setPages(1); }, 300); return () => clearTimeout(t); }, [text]);
  const params = (offset: number) => `/notify/log?${new URLSearchParams({ q, channel, status, offset: String(offset) })}`;
  const log = useQuery({
    queryKey: ["notify-log", q, channel, status, pages],
    queryFn: async () => {
      const all: CustomerMessage[] = [];
      let total = 0;
      for (let i = 0; i < pages; i++) {
        const r = await api.get<{ messages: CustomerMessage[]; total: number }>(params(i * 50));
        all.push(...r.messages); total = r.total;
        if (r.messages.length < 50) break;
      }
      return { messages: all, total };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const list = log.data?.messages ?? [];
  return (
    <div className="mt">
      <h3>Sent record</h3>
      <div className="card cm-log-bar">
        <input className="cm-search" type="search" placeholder="Search name, email, phone, address, serial…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row-wrap" style={{ gap: 6 }}>
          {([["", "All"], ["email", "📧 Email"], ["sms", "💬 Text"]] as const).map(([k, l]) => (
            <button key={k} className={`driver-filter${channel === k ? " on" : ""}`} onClick={() => { setChannel(k); setPages(1); }}>{l}</button>
          ))}
          <span style={{ width: 8 }} />
          {([["", "Any"], ["sent", "Sent"], ["failed", "Failed"]] as const).map(([k, l]) => (
            <button key={k} className={`driver-filter${status === k ? " on" : ""}`} onClick={() => { setStatus(k); setPages(1); }}>{l}</button>
          ))}
        </div>
        {log.data && <div className="small muted">{log.data.total} {log.data.total === 1 ? "message" : "messages"}{q ? ` matching \u201c${q}\u201d` : ""}</div>}
      </div>
      <ErrorText error={log.error} />
      {log.isLoading && <div className="muted mt">Loading…</div>}
      {log.data && list.length === 0 && <div className="card empty-state mt">{q || channel || status ? "Nothing matches." : "Nothing sent yet."}</div>}
      {list.length > 0 && (
        <div className="card mt">
          {list.map((m) => (
            <div key={m.id}>
              <button className="cm-open" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>
                <MessageRow m={m} showJob />
              </button>
              {open === m.id && <pre className="cm-pre cm-body">{m.body || "(No copy saved.)"}</pre>}
            </div>
          ))}
          {list.length < (log.data?.total ?? 0) && (
            <div style={{ textAlign: "center", paddingTop: 8 }}>
              <button className="btn small" disabled={log.isFetching} onClick={() => setPages(pages + 1)}>{log.isFetching ? "Loading…" : "Show more"}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** One email to every customer waiting in the pipeline (not on the schedule yet), e.g. to say deliveries are running behind. */
function BulkEmail() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["notify-bulk"],
    queryFn: () => api.get<{ ready: boolean; recipients: { id: string; name: string; email: string }[]; noEmail: number; officePhone: string }>("/notify/bulk"),
    enabled: open,
  });
  const [subject, setSubject] = useState("An update on your building delivery");
  const [text, setText] = useState("");
  const [showList, setShowList] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; failed: number; total: number; done: boolean } | null>(null);
  const body = text || `Hi {first},

We wanted to let you know we're running behind on deliveries right now, so it may take a little longer than usual to get your building to you. You're still on our list, and we'll call you as soon as we have a day for you.

Thank you for your patience!
Mid South Hauling
${q.data?.officePhone ?? "(256) 399-3562"}`;
  const send = useMutation({
    mutationFn: async () => {
      const bulkId = crypto.randomUUID();
      let sent = 0, failed = 0, total = q.data?.recipients.length ?? 0;
      setProgress({ sent, failed, total, done: false });
      for (let guard = 0; guard < 50; guard++) {
        const r = await api.post<{ sent: number; failed: number; left: number; total: number }>("/notify/bulk/send", { bulkId, subject, text: body });
        sent += r.sent; failed += r.failed; total = r.total;
        setProgress({ sent, failed, total, done: false });
        if (r.left <= 0 || r.sent + r.failed === 0) break;
      }
      setProgress({ sent, failed, total, done: true });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["notify-log"] }),
  });
  const d = q.data;
  const n = d?.recipients.length ?? 0;
  return (
    <div className="card mt">
      <div className="row">
        <b>📣 Email everyone not on the schedule yet</b>
        <button className="btn small" onClick={() => setOpen(!open)}>{open ? "Close" : "Write an email"}</button>
      </div>
      {open && (
        <div className="form mt">
          <div className="muted small">Goes to every customer waiting in the pipeline who has an email. Repos and INV hauls are left out. Write {"{first}"} for the customer's first name.</div>
          <label>Subject<input value={subject} onChange={(e) => setSubject(e.target.value)} /></label>
          <label>Message<textarea rows={9} value={body} onChange={(e) => setText(e.target.value)} /></label>
          {d && (
            <div className="small">
              <b>{n} customer{n === 1 ? "" : "s"}</b> will get it{d.noEmail ? ` · ${d.noEmail} waiting customer${d.noEmail === 1 ? " has" : "s have"} no email, so they won't` : ""}.{" "}
              {n > 0 && <button className="link-btn small" onClick={() => setShowList(!showList)}>{showList ? "Hide list" : "See who"}</button>}
              {showList && <div className="muted" style={{ marginTop: 6, maxHeight: 180, overflowY: "auto" }}>{d.recipients.map((r) => <div key={r.id}>{r.name} · {r.email}</div>)}</div>}
            </div>
          )}
          {d && !d.ready && <div className="error">Email isn't set up, so this can't send yet.</div>}
          <ErrorText error={send.error || q.error} />
          {progress && (
            <div className={progress.done ? "ok-box" : "muted small"}>
              {progress.done ? "✓ Done: " : "Sending… "}{progress.sent} sent{progress.failed ? `, ${progress.failed} failed (see the list below)` : ""}{!progress.done ? ` of ${progress.total}` : ""}.
            </div>
          )}
          <div className="row-end">
            <button className="btn pri" disabled={!d?.ready || !n || !subject.trim() || send.isPending || progress?.done === true}
              onClick={() => confirm(`Email ${n} customer${n === 1 ? "" : "s"} now? This can't be undone.`) && send.mutate()}>
              {send.isPending ? "Sending…" : `Send to ${n} customer${n === 1 ? "" : "s"}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
