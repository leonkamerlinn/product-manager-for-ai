import { createRoot } from 'react-dom/client';
import '@fontsource-variable/spline-sans/wght.css';
import '@fontsource-variable/spline-sans-mono/wght.css';
import '../../../../web/src/styles.css';
import './styles.css';
import { App } from './App.tsx';
import { Guarded } from './parts.tsx';

createRoot(document.getElementById('root')!).render(
  <Guarded name="Plan desk">
    <App />
  </Guarded>,
);
