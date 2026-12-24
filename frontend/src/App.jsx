import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import { ToastProvider } from "./contexts/ToastContext";
import { RealtimeProvider } from "./contexts/RealtimeContext";
import { ProtectedRoute } from "./routes/ProtectedRoute";
import AppLayout from "./layouts/AppLayout";
import LoginPage from "./pages/LoginPage";
import { FullPageSpinner, Spinner, EmptyState } from "./components/ui";

const OverviewPage = lazy(() => import("./pages/dashboard/OverviewPage"));
const InboxPage = lazy(() => import("./pages/inbox/InboxPage"));
const ChannelPage = lazy(() => import("./pages/channels/ChannelPage"));
const LeadsPage = lazy(() => import("./pages/leads/LeadsPage"));
const LeadDetailPage = lazy(() => import("./pages/leads/LeadDetailPage"));
const PipelinePage = lazy(() => import("./pages/pipeline/PipelinePage"));
const FollowUpsPage = lazy(() => import("./pages/followups/FollowUpsPage"));
const ArrivalsPage = lazy(() => import("./pages/arrivals/ArrivalsPage"));
const HospitalsPage = lazy(() => import("./pages/hospitals/HospitalsPage"));
const ReportsPage = lazy(() => import("./pages/reports/ReportsPage"));
const SettingsPage = lazy(() => import("./pages/settings/SettingsPage"));
const ConnectWhatsAppPage = lazy(() => import("./pages/ConnectWhatsAppPage"));
const AiDashboardPage = lazy(() => import("./pages/ai/AiDashboardPage"));
const AiInboxPage = lazy(() => import("./pages/ai/AiInboxPage"));
const AiTemplatesPage = lazy(() => import("./pages/ai/AiTemplatesPage"));
const AiTasksPage = lazy(() => import("./pages/ai/AiTasksPage"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const AutomationsPage = lazy(() => import("./pages/automations/AutomationsPage"));
const AccountsPage = lazy(() => import("./pages/accounts/AccountsPage"));
const PlanViewPage = lazy(() => import("./pages/public/PlanViewPage"));
const FeedbackPage = lazy(() => import("./pages/public/FeedbackPage"));

const LEADS = ["leads.read.all", "leads.read.own"];

function HomeRedirect() {
  const { status, can } = useAuth();
  if (status === "loading") return <FullPageSpinner />;
  if (status !== "authenticated") return <Navigate to="/login" replace />;
  return <Navigate to={can("dashboard.read") ? "/dashboard" : can(...LEADS) ? "/leads" : "/settings"} replace />;
}

const guard = (el, perms) => <ProtectedRoute perms={perms}>{el}</ProtectedRoute>;

export default function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            {/* Public: a client opens this from a one-time link to connect their WhatsApp number. */}
            <Route path="/connect/whatsapp" element={<Suspense fallback={<FullPageSpinner />}><ConnectWhatsAppPage /></Suspense>} />
            {/* Public legal pages (linked from the Meta app settings). */}
            <Route path="/privacy" element={<Suspense fallback={<FullPageSpinner />}><LegalPage doc="privacy" /></Suspense>} />
            <Route path="/terms" element={<Suspense fallback={<FullPageSpinner />}><LegalPage doc="terms" /></Suspense>} />
            <Route path="/p/plan/:token" element={<Suspense fallback={<FullPageSpinner />}><PlanViewPage /></Suspense>} />
            <Route path="/p/feedback/:token" element={<Suspense fallback={<FullPageSpinner />}><FeedbackPage /></Suspense>} />
            <Route path="/data-deletion" element={<Suspense fallback={<FullPageSpinner />}><LegalPage doc="deletion" /></Suspense>} />
            <Route path="/" element={<HomeRedirect />} />
            <Route element={<ProtectedRoute><RealtimeProvider><Suspense fallback={<div className="flex justify-center py-24"><Spinner className="h-7 w-7" /></div>}><AppLayout /></Suspense></RealtimeProvider></ProtectedRoute>}>
              <Route path="/dashboard" element={guard(<OverviewPage />, ["dashboard.read"])} />
              <Route path="/inbox" element={guard(<InboxPage />, ["inbox.read"])} />
              <Route path="/whatsapp" element={guard(<ChannelPage channel="WHATSAPP" />, ["inbox.read"])} />
              <Route path="/instagram" element={guard(<ChannelPage channel="INSTAGRAM" />, ["inbox.read"])} />
              <Route path="/facebook" element={guard(<ChannelPage channel="FACEBOOK" />, ["inbox.read"])} />
              <Route path="/gmail" element={guard(<ChannelPage channel="GMAIL" />, ["inbox.read"])} />
              <Route path="/phone-leads" element={guard(<ChannelPage channel="PHONE" />, ["inbox.read"])} />
              <Route path="/leads" element={guard(<LeadsPage />, LEADS)} />
              <Route path="/leads/:id" element={guard(<LeadDetailPage />, LEADS)} />
              <Route path="/pipeline" element={guard(<PipelinePage />, LEADS)} />
              <Route path="/follow-ups" element={guard(<FollowUpsPage />, ["followups.manage"])} />
              <Route path="/arrivals" element={guard(<ArrivalsPage />, ["arrivals.read"])} />
              <Route path="/hospitals" element={guard(<HospitalsPage />, ["hospitals.read"])} />
              <Route path="/reports" element={guard(<ReportsPage />, ["reports.read"])} />
              <Route path="/ai" element={guard(<AiDashboardPage />, ["ai.read"])} />
              <Route path="/ai-inbox" element={guard(<AiInboxPage />, ["ai.read"])} />
              <Route path="/ai-templates" element={guard(<AiTemplatesPage />, ["ai.read"])} />
              <Route path="/tasks" element={guard(<AiTasksPage />, ["ai.read"])} />
              <Route path="/automations" element={guard(<AutomationsPage />, ["automation.read"])} />
              <Route path="/accounts" element={guard(<AccountsPage />, ["accounts.read"])} />
              <Route path="/settings" element={<SettingsPage />} />
              {/* Legacy URLs from the previous version */}
              <Route path="/channels/:channel" element={<Navigate to="/inbox" replace />} />
              <Route path="*" element={<EmptyState title="Page not found" message="The page you are looking for doesn't exist." className="min-h-[60vh]" />} />
            </Route>
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
