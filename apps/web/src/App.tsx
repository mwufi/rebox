import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { Skel } from './components/bits';
import { Layout } from './frame/Frame';
import { HomePage } from './pages/Home';
import { SearchPage } from './pages/Search';
import { EntityPage } from './pages/Entity';
import { QueryPage } from './pages/Query';
import { ReviewPage } from './pages/Review';
import { ApiPage } from './pages/ApiDocs';
import { NotFound } from './pages/NotFound';
import { WorkerPage, WorkersPage } from './pages/Workers';
import { ListsPage } from './pages/Lists';
import { SettingsPage } from './pages/Settings';
import { JoinPage, SetupPage } from './pages/Arrive';

// d3-force is only needed on the graph page.
const GraphPage = lazy(() => import('./pages/Graph'));

function GraphFallback() {
  return (
    <div className="wrap graph-page">
      <div className="graph-bar">
        <Skel w={240} h={24} />
      </div>
      <div className="graph-canvas" aria-busy="true" />
    </div>
  );
}

function KindTable() {
  const { kind = '' } = useParams();
  return <Navigate to={`/query?find=${encodeURIComponent(kind)}`} replace />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="join" element={<JoinPage />} />
      <Route path="setup" element={<SetupPage />} />
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="e/:id" element={<EntityPage />} />
        <Route
          path="e/:id/graph"
          element={
            <Suspense fallback={<GraphFallback />}>
              <GraphPage />
            </Suspense>
          }
        />
        <Route path="t/:kind" element={<KindTable />} />
        <Route path="query" element={<QueryPage />} />
        <Route path="review" element={<ReviewPage />} />
        <Route path="workers" element={<WorkersPage />} />
        <Route path="workers/:id" element={<WorkerPage />} />
        <Route path="lists" element={<ListsPage />} />
        <Route path="settings/:tab?" element={<SettingsPage />} />
        <Route path="api" element={<ApiPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
