import { useQuery } from "@tanstack/react-query";
import { Navigate, Route, Routes } from "react-router-dom";
import type { Me } from "../../shared/domain";
import { api, ApiError } from "./api";
import { Login, Setup } from "./pages/Auth";
import { DriverHome } from "./pages/DriverHome";
import { DriverJobPage } from "./pages/DriverJob";
import { OfficeLayout } from "./components/OfficeLayout";
import { Board } from "./pages/Board";
import { Pending } from "./pages/Pending";
import { Completed } from "./pages/Completed";
import { Team } from "./pages/Team";
import { Account } from "./pages/Account";
import { Pricing } from "./pages/Pricing";
import { ImportPage } from "./pages/Import";
import { JobPhotos } from "./pages/JobPhotos";
import { DriverFuel } from "./pages/DriverFuel";
import { DriverAddInv } from "./pages/DriverAddInv";
import { Accounting } from "./pages/Accounting";
import { Landing } from "./pages/Landing";
import { PrivateMoves } from "./pages/PrivateMoves";
import { SchedulingNotes } from "./pages/SchedulingNotes";
import { CornerPage } from "./pages/Corner";
import { OrderPage } from "./pages/OrderPage";
import { OrdersPage } from "./pages/Orders";
import { ShopBuilds } from "./pages/ShopBuilds";
import { CustomerMessagesPage } from "./components/CustomerMessages";
import { InventoryPage } from "./pages/Inventory";
import { DriverShell } from "./pages/DriverHome";

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return await api.get<Me>("/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 60_000,
  });
}

/** The public order form works signed in or out; everything else goes through the normal app. */
export function App() {
  if (window.location.pathname.startsWith("/order/")) return <OrderPage />;
  return <MainApp />;
}

function MainApp() {
  const me = useMe();
  const setup = useQuery({
    queryKey: ["setup"],
    queryFn: () => api.get<{ needsSetup: boolean }>("/setup"),
    enabled: me.data === null,
  });

  if (me.isLoading || (me.data === null && setup.isLoading)) return <div className="center-screen muted">Loading…</div>;
  if (me.isError) return <div className="center-screen">Can't reach the server. Check your connection and refresh.</div>;
  if (!me.data) {
    if (setup.data?.needsSetup) return <Setup />;
    // Signed out: the public site. "/" is the private-move ad and quote form; drivers sign in at /login.
    return (
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Login />} />
      </Routes>
    );
  }

  const user = me.data;
  if (user.role === "driver") {
    return (
      <Routes>
        <Route path="/" element={<DriverHome me={user} />} />
        <Route path="/log" element={<DriverHome me={user} tab="log" />} />
        <Route path="/week" element={<DriverHome me={user} tab="week" />} />
        <Route path="/fuel" element={<DriverFuel me={user} />} />
        <Route path="/add-inv" element={<DriverAddInv me={user} initialType="inv_haul" />} />
        <Route path="/add-job" element={<DriverAddInv me={user} />} />
        {user.inventory && <Route path="/inventory" element={<DriverShell me={user}><div className="pad-x" style={{ paddingTop: 12 }}><InventoryPage me={user} mobile /></div></DriverShell>} />}
        <Route path="/job/:id" element={<DriverJobPage />} />
        <Route path="/account" element={<Account me={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<OfficeLayout me={user} />}>
        <Route path="/" element={<Board me={user} />} />
        {user.permissions.viewPendingExpenses && <Route path="/pending" element={<Pending />} />}
        <Route path="/completed" element={<Completed />} />
        {user.permissions.editSchedule && <Route path="/notes" element={<SchedulingNotes />} />}
        <Route path="/corner" element={<CornerPage me={user} />} />
        {user.permissions.viewFinancial && <Route path="/orders" element={<OrdersPage />} />}
        {user.permissions.editSchedule && <Route path="/moves" element={<PrivateMoves />} />}
        {user.permissions.editSchedule && <Route path="/messages" element={<CustomerMessagesPage />} />}
        {user.inventory && <Route path="/inventory" element={<InventoryPage me={user} />} />}
        {user.permissions.viewPipeline && <Route path="/shop" element={<ShopBuilds />} />}
        {user.permissions.viewFinancial && <Route path="/accounting" element={<Accounting />} />}
        {user.permissions.editSchedule && <Route path="/import" element={<ImportPage />} />}
        <Route path="/photos/:id" element={<JobPhotos />} />
        {user.permissions.approveExpenses && <Route path="/pricing" element={<Pricing />} />}
        {user.permissions.manageTeam && <Route path="/team" element={<Team me={user} />} />}
        {user.permissions.submitJobs && <Route path="/job/:id" element={<DriverJobPage />} />}
        <Route path="/account" element={<Account me={user} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
