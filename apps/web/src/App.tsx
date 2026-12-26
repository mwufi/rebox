import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from './frame/Frame';
import { HomePage } from './pages/Home';
import { SearchPage } from './pages/Search';
import { EntityPage, EntrySkeleton } from './pages/Entity';
import { QueryRedirect, TablePage } from './pages/Table';
import { NotFound } from './pages/NotFound';

// The pages most visits never open load when they are.
const ExplorePage = lazy(() => import('./pages/Explore'));
const GraphPage = lazy(() => import('./pages/Graph'));
const ViewPage = lazy(() => import('./pages/View'));
const LivePage = lazy(() => import('./pages/Live'));
const InboxPage = lazy(() => import('./pages/Inbox'));
const HistoryPage = lazy(() => import('./pages/History').then((m) => ({ default: m.HistoryPage })));
const ImportPage = lazy(() => import('./pages/Import').then((m) => ({ default: m.GraphImportPage })));
const CrmRoutes = lazy(() => import('./crm/Pages'));
const ReviewPage = lazy(() => import('./pages/Review').then((m) => ({ default: m.ReviewPage })));
const WorkersPage = lazy(() => import('./pages/Workers').then((m) => ({ default: m.WorkersPage })));
const WorkerPage = lazy(() => import('./pages/Workers').then((m) => ({ default: m.WorkerPage })));
const SharedPage = lazy(() => import('./pages/SharedList').then((m) => ({ default: m.SharedPage })));
const ListsPage = lazy(() => import('./pages/Lists').then((m) => ({ default: m.ListsPage })));
const SettingsPage = lazy(() => import('./pages/Settings').then((m) => ({ default: m.SettingsPage })));
const ApiPage = lazy(() => import('./pages/ApiDocs').then((m) => ({ default: m.ApiPage })));
const ConnectPage = lazy(() => import('./pages/Connect').then((m) => ({ default: m.ConnectPage })));
const StartPage = lazy(() => import('./pages/Start').then((m) => ({ default: m.StartPage })));
const JoinPage = lazy(() => import('./pages/Arrive').then((m) => ({ default: m.JoinPage })));
const SetupPage = lazy(() => import('./pages/Arrive').then((m) => ({ default: m.SetupPage })));

export function AppRoutes() {
  return (
    <Suspense fallback={null}>
      <Routes>
        <Route path="join" element={<JoinPage />} />
        <Route path="setup" element={<SetupPage />} />
        <Route path="connect" element={<ConnectPage />} />
        <Route path="start" element={<StartPage />} />
        <Route element={<Layout />}>
          <Route index element={<HomePage />} />
          <Route path="explore" element={<ExplorePage />} />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="live" element={<LivePage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="e/:id" element={<EntityPage />} />
          <Route
            path="e/:id/graph"
            element={
              <Suspense fallback={<EntrySkeleton />}>
                <GraphPage />
              </Suspense>
            }
          />
          <Route path="e/:id/history" element={<HistoryPage />} />
          <Route path="t/:kind" element={<TablePage />} />
          <Route path="v/:id" element={<ViewPage />} />
          <Route path="query" element={<QueryRedirect />} />
          <Route path="review" element={<ReviewPage />} />
          <Route path="workers" element={<WorkersPage />} />
          <Route path="workers/:id" element={<WorkerPage />} />
          <Route path="shared" element={<SharedPage />} />
          <Route path="lists/:id?" element={<ListsPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="crm/:space/*" element={<CrmRoutes />} />
          <Route path="settings/:tab?" element={<SettingsPage />} />
          <Route path="api" element={<ApiPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
