import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { AccessGate, SessionLoading } from './Access';

const App = lazy(() => import('./main'));

createRoot(document.getElementById('root')!).render(<AccessGate>{(viewer, signOut) =>
  <Suspense fallback={<SessionLoading />}>
    <App key={viewer.id} viewer={viewer} signOut={signOut} />
  </Suspense>
}</AccessGate>);
