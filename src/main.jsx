import React, { useState, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import PaymintApp from './App.jsx';
import HealthcareApp from './hc/HealthcareApp.jsx';
import './styles/index.css';

function RootApp() {
  const [pathname, setPathname] = useState(() => window.location.pathname || '/');

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = (to) => {
    if (to === pathname) return;
    window.history.pushState({}, '', to);
    const nextPath = to.split('?')[0] || '/';
    setPathname(nextPath);
    window.scrollTo(0, 0);
  };

  if (pathname.startsWith('/paymint')) {
    return (
      <div className="paymint-legacy-root">
        <PaymintApp />
      </div>
    );
  }

  return <HealthcareApp pathname={pathname} onNavigate={navigate} />;
}

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }
  componentDidCatch(error, errorInfo) {
    console.error('[App Crash Caught]', error, errorInfo);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 text-center">
          <h2 className="text-xl font-semibold text-slate-900 mb-2">Something went wrong</h2>
          <p className="text-sm text-slate-600 mb-6 max-w-md">{this.state.error?.message || 'Unexpected error'}</p>
          <button
            onClick={() => {
              try { localStorage.clear(); sessionStorage.clear(); } catch {}
              window.location.reload();
            }}
            className="px-5 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium"
          >
            Reload App
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <RootApp />
    </RootErrorBoundary>
  </React.StrictMode>
);
