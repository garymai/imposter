import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

function areResetKeysEqual(prevKeys, nextKeys) {
  if (prevKeys === nextKeys) return true;
  if (!Array.isArray(prevKeys) || !Array.isArray(nextKeys)) return false;
  if (prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    if (!Object.is(prevKeys[i], nextKeys[i])) return false;
  }
  return true;
}

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('ErrorBoundary caught an error:', error, errorInfo);
    if (typeof this.props.onError === 'function') {
      this.props.onError(error, errorInfo);
    }
  }

  componentDidUpdate(prevProps) {
    if (
      this.state.hasError &&
      Array.isArray(this.props.resetKeys) &&
      !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.setState({ hasError: false, error: null });
    }
  }

  resetErrorBoundary = () => {
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { fallback } = this.props;
    if (typeof fallback === 'function') {
      return fallback({
        error: this.state.error,
        resetErrorBoundary: this.resetErrorBoundary
      });
    }
    if (fallback !== undefined) {
      return fallback;
    }

    return (
      <div className="min-h-[100dvh] bg-slate-950 text-slate-100 flex items-center justify-center p-3 sm:p-6">
        <main className="w-full max-w-md min-w-0 bg-slate-900 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
            <AlertCircle className="w-6 h-6" aria-hidden="true" />
          </div>
          <div role="alert" aria-live="assertive" className="space-y-1.5">
            <h1 className="text-xl font-extrabold text-white break-words">Something went wrong</h1>
            <p className="text-sm text-slate-300 break-words">
              The app hit an unexpected error. Reload the page to get back into the game.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-w-0 max-w-full px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold flex flex-wrap items-center justify-center gap-2 text-center leading-tight transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <RefreshCw className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Reload Page</span>
            </button>
          </div>
        </main>
      </div>
    );
  }
}
