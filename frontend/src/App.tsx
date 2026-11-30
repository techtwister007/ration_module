import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Shell } from "./components/Shell";
import { Skeleton } from "./components/ui";
import { useAuth } from "./lib/auth";
import Home from "./pages/Home";

// heavy screens are split so the first load stays small on cheap phones
const AuthPage = lazy(() => import("./pages/AuthPage"));
const Onboarding = lazy(() => import("./components/Onboarding").then((m) => ({ default: m.Onboarding })));
const ProjectPage = lazy(() => import("./pages/ProjectPage"));
const ClipEditor = lazy(() => import("./pages/ClipEditor"));
const Admin = lazy(() => import("./pages/Admin"));
const Results = lazy(() => import("./pages/Results"));
const Review = lazy(() => import("./pages/Review"));
const ws = () => import("./pages/Workspace");
const ag = () => import("./pages/Agency");
const ac = () => import("./pages/Account");
const ProjectsPage = lazy(() => ws().then((m) => ({ default: m.ProjectsPage })));
const ExportsPage = lazy(() => ws().then((m) => ({ default: m.ExportsPage })));
const BoardPage = lazy(() => ws().then((m) => ({ default: m.BoardPage })));
const CalendarPage = lazy(() => ws().then((m) => ({ default: m.CalendarPage })));
const PostKitPage = lazy(() => ws().then((m) => ({ default: m.PostKitPage })));
const ClientsPage = lazy(() => ag().then((m) => ({ default: m.ClientsPage })));
const ClientReportPage = lazy(() => ag().then((m) => ({ default: m.ClientReportPage })));
const TeamPage = lazy(() => ag().then((m) => ({ default: m.TeamPage })));
const BrandPage = lazy(() => ag().then((m) => ({ default: m.BrandPage })));
const InvitePage = lazy(() => ag().then((m) => ({ default: m.InvitePage })));
const PricingPage = lazy(() => ac().then((m) => ({ default: m.PricingPage })));
const AccountPage = lazy(() => ac().then((m) => ({ default: m.AccountPage })));
const LegalPage = lazy(() => ac().then((m) => ({ default: m.LegalPage })));
const SharePage = lazy(() => ac().then((m) => ({ default: m.SharePage })));

function PageLoading() {
  return (
    <div className="space-y-4 pt-2">
      <Skeleton className="h-9 w-1/2" />
      <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-56 rounded-3xl" />)}</div>
    </div>
  );
}

function hideSplash() {
  const s = document.getElementById("splash");
  if (!s || s.classList.contains("hide")) return;
  // first open of a session: let the brand animation finish (~1.1 s); afterwards: get out of the way
  let first = true;
  try {
    first = !sessionStorage.getItem("ck_splashed");
    sessionStorage.setItem("ck_splashed", "1");
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    s.classList.add("hide");
    setTimeout(() => s.remove(), 500);
  }, first ? Math.max(0, 1150 - performance.now()) : 0);
}

export default function App() {
  const { user, loading } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [onboard, setOnboard] = useState(false);
  useEffect(() => {
    if (!loading) hideSplash();
  }, [loading]);
  useEffect(() => {
    if (user && (sp.get("welcome") === "1" || !(user.prefs as { onboarded?: boolean }).onboarded) && loc.pathname === "/") setOnboard(true);
  }, [user, sp, loc.pathname]);
  if (loading) return null;

  // public pages (no login)
  const publicRoutes = (
    <>
      <Route path="/review/:token" element={<Review />} />
      <Route path="/legal/:page" element={<LegalPage />} />
    </>
  );
  if (!user) {
    return (
      <Suspense fallback={null}>
        <Routes>
          {publicRoutes}
          <Route path="/login" element={<AuthPage />} />
          <Route path="/signup" element={<AuthPage />} />
          <Route path="/invite/:token" element={<div className="px-4"><InvitePage /></div>} />
          <Route path="*" element={<Navigate to="/signup" replace state={{ from: loc.pathname + loc.search }} />} />
        </Routes>
      </Suspense>
    );
  }
  if (loc.pathname.startsWith("/review/") || loc.pathname.startsWith("/legal/")) {
    return <Suspense fallback={null}><Routes>{publicRoutes}</Routes></Suspense>;
  }
  return (
    <Shell>
      <Suspense fallback={<PageLoading />}>
        <div key={loc.pathname.split("/")[1]} className="anim-fade">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/projects/:id" element={<ProjectPage />} />
            <Route path="/clips/:id" element={<ClipEditor />} />
            <Route path="/exports" element={<ExportsPage />} />
            <Route path="/results" element={<Results />} />
            <Route path="/board" element={<BoardPage />} />
            <Route path="/calendar" element={<CalendarPage />} />
            <Route path="/post/:id" element={<PostKitPage />} />
            <Route path="/clients" element={<ClientsPage />} />
            <Route path="/report/:id" element={<ClientReportPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/brand" element={<BrandPage />} />
            <Route path="/invite/:token" element={<InvitePage />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/admin" element={user.is_admin ? <Admin /> : <Navigate to="/" />} />
            <Route path="/share" element={<SharePage />} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="/signup" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </Suspense>
      {onboard && (
        <Suspense fallback={null}>
          <Onboarding open={onboard} onDone={() => { setOnboard(false); if (sp.get("welcome")) nav("/", { replace: true }); }} />
        </Suspense>
      )}
    </Shell>
  );
}
