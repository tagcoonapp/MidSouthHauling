import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Me } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "../components/bits";
import { fmtDateTime } from "../util";

interface Msg { id: string; text: string; createdAt: string; userId: string; name: string; color: string }

/** Unread count for the menu: messages from the others since this person last opened the page. */
export function useCornerUnread() {
  return useQuery({ queryKey: ["corner-unread"], queryFn: () => api.get<{ unread: number }>("/corner/unread"), refetchInterval: 60_000 });
}

/** Jason's Corner: Brett, Jeff and Jason talk to each other. */
export function CornerPage({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["corner"], queryFn: () => api.get<{ messages: Msg[]; lastSeen: string }>("/corner"), refetchInterval: 20_000 });
  // What was new when the page opened stays marked while it's open.
  const [newSince, setNewSince] = useState<string | null>(null);
  const seen = useMutation({ mutationFn: () => api.post("/corner/seen"), onSuccess: () => qc.invalidateQueries({ queryKey: ["corner-unread"] }) });
  useEffect(() => {
    if (!q.data) return;
    if (newSince === null) setNewSince(q.data.lastSeen);
    // Looking at the page counts as seeing whatever is on it.
    const latest = q.data.messages.at(-1);
    if (latest && latest.userId !== me.id && latest.createdAt > q.data.lastSeen) seen.mutate();
    else if (newSince === null) seen.mutate();
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: () => api.post("/corner", { text }),
    onSuccess: () => { setText(""); qc.invalidateQueries({ queryKey: ["corner"] }); },
  });
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [q.data?.messages.length]);

  const msgs = q.data?.messages ?? [];
  return (
    <div className="corner">
      <div className="top"><div><h1>Jason's Corner</h1><div className="muted">Brett, Jeff and Jason. Drivers can't see this.</div></div></div>
      <div className="card corner-list">
        {q.isLoading && <div className="muted pad">Loading…</div>}
        {!q.isLoading && msgs.length === 0 && <div className="muted pad">No messages yet. Say something.</div>}
        {msgs.map((m, i) => {
          const mine = m.userId === me.id;
          const firstNew = newSince !== null && !mine && m.createdAt > newSince && !msgs.slice(0, i).some((x) => x.userId !== me.id && x.createdAt > newSince);
          return (
            <div key={m.id}>
              {firstNew && <div className="corner-new">New</div>}
              <div className={`corner-msg${mine ? " mine" : ""}`}>
                <div className="corner-who"><i className="dot" style={{ background: m.color }} /> <b>{mine ? "You" : m.name}</b> <span className="muted small">{fmtDateTime(m.createdAt)}</span></div>
                <div className="corner-text">{m.text}</div>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form className="corner-send" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send.mutate(); }}>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a note…"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (text.trim()) send.mutate(); } }} />
        <button className="btn pri" disabled={!text.trim() || send.isPending}>{send.isPending ? "Sending…" : "Send"}</button>
      </form>
      <ErrorText error={send.error} />
    </div>
  );
}
