import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCornerUnread } from "../pages/Corner";
import { useNewOrders } from "../pages/Orders";
import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { ROLE_LABELS, type Me, type OfficeJob } from "../../../shared/domain";
import { api } from "../api";
import { Logo, ThemeToggle } from "./bits";
import { useSchedulingNotes } from "../pages/SchedulingNotes";
import { useInquiries } from "../pages/PrivateMoves";
import { useShopBuilds } from "../pages/ShopBuilds";

export function OfficeLayout({ me }: { me: Me }) {
  const qc = useQueryClient();
  const pending = useQuery({
    queryKey: ["pending"],
    queryFn: () => api.get<OfficeJob[]>("/pending"),
    enabled: me.permissions.viewPendingExpenses,
    refetchInterval: 60_000,
  });

  const notes = useSchedulingNotes(me.permissions.editSchedule);
  const inquiries = useInquiries(me.permissions.editSchedule);
  const newInq = (inquiries.data ?? []).filter((i) => i.status === "new").length;
  const shop = useShopBuilds(me.permissions.viewPipeline);

  // Phones: the menu folds into a ☰ button and closes after picking a page.
  const [menuOpen, setMenuOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setMenuOpen(false), [loc.pathname]);
  const corner = useCornerUnread();
  const orders = useNewOrders(me.permissions.viewFinancial);
  const newOrders = orders.data?.new ?? 0;
  const cornerNew = corner.data?.unread ?? 0;
  const alerts = newInq + (pending.data?.length ?? 0) + cornerNew + newOrders;

  async function logout() {
    await api.post("/logout");
    qc.clear();
    location.href = "/";
  }

  return (
    <div className="office">
      <aside className={`side${menuOpen ? " menu-open" : ""}`}>
        <div className="side-top">
          <Logo light />
          <button className="menu-btn" aria-expanded={menuOpen} aria-label="Menu" onClick={() => setMenuOpen((v) => !v)}>
            {menuOpen ? "✕" : "☰"}{!menuOpen && alerts > 0 && <span className="menu-dot">{alerts}</span>}
          </button>
        </div>
        <nav>
          <NavLink to="/" end>Schedule</NavLink>
          <NavLink to="/corner">Jason's Corner {cornerNew ? <span className="badge corner-badge">{cornerNew}</span> : null}</NavLink>
          {me.permissions.viewPipeline && (
            <NavLink to="/shop">Shop builds {shop.data?.waiting.length ? <span className="badge soft">{shop.data.waiting.length}</span> : null}</NavLink>
          )}
          {me.permissions.editSchedule && (
            <NavLink to="/moves">Private moves {newInq ? <span className="badge">{newInq}</span> : null}</NavLink>
          )}
          {me.permissions.editSchedule && <NavLink to="/messages">Customer msgs</NavLink>}
          {me.inventory && <NavLink to="/inventory">Inventory</NavLink>}
          {me.permissions.viewFinancial && <NavLink to="/orders">Orders {newOrders ? <span className="badge corner-badge">{newOrders}</span> : null}</NavLink>}
          {me.permissions.editSchedule && (
            <NavLink to="/notes">Sched. notes {notes.data?.length ? <span className="badge soft">{notes.data.length}</span> : null}</NavLink>
          )}
          {me.permissions.viewPendingExpenses && (
            <NavLink to="/pending">
              Pending {pending.data?.length ? <span className="badge">{pending.data.length}</span> : null}
            </NavLink>
          )}
          <NavLink to="/completed">Completed</NavLink>
          {me.permissions.viewFinancial && <NavLink to="/accounting">Accounting</NavLink>}
          {me.permissions.approveExpenses && <NavLink to="/pricing">Pricing</NavLink>}
          {me.permissions.manageTeam && <NavLink to="/team">Team</NavLink>}
          <NavLink to="/account">My account</NavLink>
        </nav>
        <div className="who">
          <div>{me.name}</div>
          <div className="muted-light">{ROLE_LABELS[me.role]}</div>
          <button className="link-light" onClick={logout}>Sign out</button>
          <ThemeToggle />
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
