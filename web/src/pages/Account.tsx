import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ROLE_LABELS, type Me } from "../../../shared/domain";
import { api } from "../api";
import { ErrorText } from "../components/bits";

export function Account({ me }: { me: Me }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({
    mutationFn: () => api.post("/me/password", { current, next }),
    onSuccess: () => { setCurrent(""); setNext(""); },
  });
  return (
    <div className={me.role === "driver" ? "pad" : ""} style={{ maxWidth: 440 }}>
      {me.role === "driver" && <Link to="/" className="small">‹ Back</Link>}
      <h1 style={{ marginTop: 8 }}>My account</h1>
      <p className="muted">{me.name} · {me.username} · {ROLE_LABELS[me.role]}</p>
      <PhoneNotifications />
      <form className="form card pad" style={{ marginTop: 16 }} onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
        <h2>Change password</h2>
        <label>Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
        <label>New password (8+ characters)<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} /></label>
        <ErrorText error={change.error} />
        {change.isSuccess && <div className="ok-box">Password changed.</div>}
        <button className="btn pri" disabled={change.isPending}>Change password</button>
      </form>
    </div>
  );
}

/** Turn on phone notifications for this phone (needs the home-screen app on iPhone). */
function PhoneNotifications() {
  const q = useQuery({ queryKey: ["push"], queryFn: () => api.get<{ ready: boolean; publicKey: string | null; orders: boolean; phones: number }>("/push") });
  const [state, setState] = useState<string>("");
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    (async () => {
      const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
      const sub = await reg?.pushManager?.getSubscription();
      setOn(!!sub);
    })().catch(() => setOn(false));
  }, []);
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const standalone = typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true);
  const turnOn = async () => {
    setState("");
    try {
      if ((await Notification.requestPermission()) !== "granted") { setState("Notifications were blocked. Allow them for this app in your phone's Settings, then try again."); return; }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const key = Uint8Array.from(atob(q.data!.publicKey!.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((q.data!.publicKey!.length + 3) % 4)), (ch) => ch.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await api.post("/push/subscribe", sub.toJSON());
      setOn(true);
      await api.post("/push/test");
      setState("✓ On. A test notification is on its way.");
      q.refetch();
    } catch (e) { setState(e instanceof Error ? e.message : String(e)); }
  };
  const turnOff = async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) { await api.post("/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    setOn(false); setState("Turned off on this phone."); q.refetch();
  };
  if (!q.data) return null;
  return (
    <div className="card pad form" style={{ marginTop: 16 }}>
      <h2>📲 Phone notifications</h2>
      <div className="muted small">{q.data.orders ? "You get a notification on this phone for every new building order." : "Notifications for things sent to your account."}</div>
      {!q.data.ready && <div className="error">Notifications aren't set up on the site yet.</div>}
      {q.data.ready && !supported && <div className="muted small">This browser can't get notifications. On iPhone, open the site from its <b>home-screen icon</b> (Share → Add to Home Screen), then come back here.</div>}
      {q.data.ready && supported && !standalone && /iPhone|iPad/.test(navigator.userAgent) && <div className="muted small">On iPhone this only works from the <b>home-screen icon</b>. Open the app from your home screen, then tap the button.</div>}
      {q.data.ready && supported && (on
        ? <div className="row-wrap" style={{ gap: 8 }}><span className="ok-text">✓ On for this phone</span><button className="btn small" onClick={() => api.post("/push/test").then(() => setState("Test sent."), (e) => setState(e.message))}>Send a test</button><button className="btn small" onClick={turnOff}>Turn off</button></div>
        : <button className="btn pri" onClick={turnOn}>Turn on notifications on this phone</button>)}
      {state && <div className="small">{state}</div>}
    </div>
  );
}
