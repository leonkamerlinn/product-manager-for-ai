import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { installReporters, reportProblem } from './report.ts';
import './styles.css';

installReporters();

/** A crash while rendering: report it, say so, and offer a reload. Navigating away clears it. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportProblem({
      message: `${error.name}: ${error.message}`,
      stack: `${error.stack ?? ''}${info.componentStack ? `\n\nComponent stack:${info.componentStack}` : ''}`,
    });
  }

  componentDidMount() {
    window.addEventListener('hashchange', this.clear);
  }

  componentWillUnmount() {
    window.removeEventListener('hashchange', this.clear);
  }

  clear = () => {
    if (this.state.error) this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="main">
        <section className="crash">
          <h1>Something broke on this page</h1>
          <p>It's on the Problems page, with the details.</p>
          <div className="row-actions">
            <button type="button" className="button primary" onClick={() => window.location.reload()}>
              Reload
            </button>
            <a className="button" href="#/problems">
              Open Problems
            </a>
          </div>
        </section>
      </main>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
