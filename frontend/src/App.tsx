import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Shell } from "./components/Shell";
import { Spinner } from "./components/ui";
import { useAuth } from "./lib/auth";
import AuthPage from "./pages/AuthPage";
import Home from "./pages/Home";

// heavy screens are split out so the first load stays small on cheap phones
const ProjectPage = lazy(() => import("./pages/ProjectPage"));
const ClipEditor = lazy(() => import("./pages/ClipEditor"));
const other = () => import("./pages/Other");
const ProjectsPage = lazy(() => other().then((m) => ({ default: m.ProjectsPage })));
const ExportsPage = lazy(() => other().then((m) => ({ default: m.ExportsPage })));
const PricingPage = lazy(() => other().then((m) => ({ default: m.PricingPage })));
const AccountPage = lazy(() => other().then((m) => ({ default: m.AccountPage })));
const AdminPage = lazy(() => other().then((m) => ({ default: m.AdminPage })));
const SharePage = lazy(() => other().then((m) => ({ default: m.SharePage })));

function Loading() {
  return (
    <div className="flex min-h-[50dvh] items-center justify-center">
      <Spinner className="h-7 w-7" />
    </div>
  );
}

export default function App() {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route path="/signup" element={<AuthPage />} />
        <Route path="*" element={<Navigate to="/signup" replace state={{ from: loc.pathname + loc.search }} />} />
      </Routes>
    );
  }
  return (
    <Shell>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:id" element={<ProjectPage />} />
          <Route path="/clips/:id" element={<ClipEditor />} />
          <Route path="/exports" element={<ExportsPage />} />
          <Route path="/pricing" element={<PricingPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/admin" element={user.is_admin ? <AdminPage /> : <Navigate to="/" />} />
          <Route path="/share" element={<SharePage />} />
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="/signup" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </Shell>
  );
}
