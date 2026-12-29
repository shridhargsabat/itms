import '@fontsource/fraunces/500.css';
import '@fontsource/fraunces/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/outfit';
import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import './index.css';
import '@/motion/motion.css';
import '@/calm/calm.css';
import '@/console/console.css';
import '@/neu/neu.css';
import '@/opus/opus.css';
import Layout from '@/components/Layout';
import CalmShell from '@/calm/CalmShell';
import ConsoleShell from '@/console/ConsoleShell';
import NeuShell from '@/neu/NeuShell';
import OpusShell from '@/opus/OpusShell';
import OfflineBanner from '@/components/OfflineBanner';
import { WhatsNewHost } from '@/components/WhatsNewSheet';
import RouteErrorBoundary from '@/components/RouteErrorBoundary';
import { RequireAuth } from '@/components/RequireAuth';
import { initGlobalErrorReporting } from '@/lib/errorBeacon';
// Route-level code splitting: each view is its own chunk, loaded on first
// navigation (Vite emits per-lazy-import chunks + a vendor chunk below).
// Views resolve through the per-family registry (views/familyRegistry.tsx):
// glass renders today's lazy imports; calm/console fall back to them until
// their own view for a route lands.
import { FamilyView, useThemeFamily } from '@/views/familyRegistry';
import OpusAppsGate from '@/opus/OpusAppsGate';
import { OpusPortalGate, shouldRedirectToPortal } from '@/opus/OpusPortalShell';
import { getCachedUser, getRoles, shouldRetryQuery } from '@/api/client';
import { isStaffUser } from '@/lib/roleLabel';
import { captureInstallPrompt, initSwUpdateHandling } from '@/lib/pwa';
import { MotionProvider } from '@/motion/MotionProvider';
import { reloadOnceForStaleBundle } from '@/lib/chunkRecovery';

captureInstallPrompt();
initSwUpdateHandling();
initGlobalErrorReporting();
// Vite fires `vite:preloadError` when a preloaded/lazily imported chunk
// fails (e.g. an old-bundle hash 404s after a deploy swapped the precache).
// Suppress Vite's own handling and reload at most once per window instead
// of surfacing a dead chunk in Suspense.
window.addEventListener('vite:preloadError', (e) => {
  e.preventDefault();
  reloadOnceForStaleBundle();
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // R3-CT-07 (#294): one retry for transient failures, none after a 401
      // (session already purged/bounced — see shouldRetryQuery in client.ts).
      retry: shouldRetryQuery,
    },
  },
});

/** Authed shell: calm gets CalmShell, console gets ConsoleShell, neu gets
 *  NeuShell, opus gets OpusShell, glass keeps Layout. F12 (#458): a non-staff
 *  opus user landing on a workspace route is redirected to /portal (guard
 *  lives here only — never useLogin/RequireAuth). */
function AppShell() {
  const family = useThemeFamily();
  const location = useLocation();
  const user = getCachedUser();
  const roles = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  if (
    shouldRedirectToPortal({
      family,
      pathname: location.pathname,
      signedIn: Boolean(user),
      rolesFetched: roles.isFetched,
      staff: isStaffUser(user, roles.data),
    })
  ) {
    return <Navigate to="/portal" replace />;
  }
  if (family === 'calm') return <CalmShell />;
  if (family === 'console') return <ConsoleShell />;
  if (family === 'neu') return <NeuShell />;
  if (family === 'opus') return <OpusShell />;
  return <Layout />;
}

// F12 (#458): opus-only portal views, lazy like the workspace views.
const OpusPortalHome = lazy(() => import('@/opus/OpusPortalHome'));
const OpusPortalRequests = lazy(() => import('@/opus/OpusPortalRequests'));
const OpusPortalDevices = lazy(() => import('@/opus/OpusPortalDevices'));
const OpusPortalCover = lazy(() => import('@/opus/OpusPortalCover'));
const OpusPortalSoftware = lazy(() => import('@/opus/OpusPortalSoftware'));
const OpusPortalTeam = lazy(() => import('@/opus/OpusPortalTeam'));
const OpusPortalApps = lazy(() => import('@/opus/OpusPortalApps'));

/** Shown while a lazy route chunk downloads (first visit to a view). */
function RouteFallback() {
  return (
    <div role="status" aria-label="Loading page" className="flex min-h-dvh items-center justify-center bg-base">
      <LoaderCircle className="h-6 w-6 animate-spin text-accent" aria-hidden="true" />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionProvider>
    <QueryClientProvider client={queryClient}>
      {/* GL-QA-03 (#348): the offline banner mounts at the app shell, NOT in
          Layout behind RequireAuth — a cold/offline first navigation (auth
          check still pending or failed) must still render it immediately. */}
      <OfflineBanner />
      <BrowserRouter>
        <WhatsNewHost />
        <Suspense fallback={<RouteFallback />}>
          <RouteErrorBoundary>
            <Routes>
              <Route path="/login" element={<FamilyView name="LOGIN" />} />
                <Route path="/forgot-password" element={<FamilyView name="PASSWORD_FLOW" />} />
                <Route path="/reset-password" element={<FamilyView name="PASSWORD_FLOW" />} />
                {/* #53: SSO landing — must be OUTSIDE RequireAuth (token arrives in the URL) */}
                <Route path="/oauth/callback" element={<FamilyView name="OAUTH_CALLBACK" />} />
              {/* F12 (#458): opus-only portal group, sibling of the workspace
                  group; OpusPortalGate redirects every other family to /. */}
              <Route
                element={
                  <RequireAuth>
                    <OpusPortalGate />
                  </RequireAuth>
                }
              >
                <Route path="/portal" element={<OpusPortalHome />} />
                <Route path="/portal/tickets" element={<OpusPortalRequests />} />
                <Route path="/portal/assets" element={<OpusPortalDevices />} />
                <Route path="/portal/warranty" element={<OpusPortalCover />} />
                <Route path="/portal/licenses" element={<OpusPortalSoftware />} />
                <Route path="/portal/team" element={<OpusPortalTeam />} />
                <Route path="/portal/apps" element={<OpusPortalApps />} />
              </Route>
              <Route
                element={
                  <RequireAuth>
                    <AppShell />
                  </RequireAuth>
                }
              >
                <Route path="/" element={<FamilyView name="DASHBOARD" />} />
                <Route path="/analytics" element={<FamilyView name="ANALYTICS" />} />
                <Route path="/assets" element={<FamilyView name="ASSETS" />} />
                <Route path="/warranty" element={<FamilyView name="WARRANTY" />} />
                <Route path="/onboarding" element={<FamilyView name="ONBOARDING" />} />
                {/* F6 (#452): net-new opus-only route, no RouteKey/glass fallback */}
                <Route path="/apps" element={<OpusAppsGate />} />
                <Route path="/notifications" element={<FamilyView name="NOTIFICATIONS" />} />
                <Route path="/requests" element={<FamilyView name="REQUESTS" />} />
                <Route path="/licenses" element={<FamilyView name="LICENSES" />} />
                <Route path="/tickets" element={<FamilyView name="TICKETS" />} />
                <Route path="/cmdb" element={<FamilyView name="CMDB" />} />
                <Route path="/audit" element={<FamilyView name="AUDIT" />} />
                <Route path="/masters" element={<FamilyView name="MASTERS" />} />
                <Route path="/settings" element={<FamilyView name="SETTINGS" />} />
                <Route path="/offline" element={<FamilyView name="OFFLINE" />} />
                <Route path="/account" element={<FamilyView name="ACCOUNT" />} />
                <Route path="/kb" element={<FamilyView name="KB" />} />
                <Route path="/reports" element={<FamilyView name="REPORTS" />} />
                <Route path="/scan" element={<FamilyView name="SCAN" />} />
                <Route path="/labels" element={<FamilyView name="LABELS" />} />
                <Route path="/changelog" element={<FamilyView name="CHANGELOG" />} />
                <Route path="*" element={<FamilyView name="NOT_FOUND" />} />
              </Route>
            </Routes>
          </RouteErrorBoundary>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
    </MotionProvider>
  </StrictMode>,
);
