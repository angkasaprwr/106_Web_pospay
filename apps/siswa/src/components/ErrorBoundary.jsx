import { Component } from 'react';

/**
 * ErrorBoundary — mencegah halaman berubah menjadi blank page (white screen)
 * ketika terjadi error pada saat render sebuah komponen.
 *
 * Error yang tidak tertangani di React akan me-unmount seluruh pohon render
 * sehingga layar menjadi putih. Dengan boundary ini, error cukup ditampilkan
 * sebagai fallback UI dan sisa aplikasi tetap berfungsi normal.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    // Update state agar render fallback pada langkah berikutnya.
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    // Hanya tampilkan detail teknis pada mode development (Vite: import.meta.env.DEV).
    if (import.meta.env.DEV) {
      // eslint-disable-next-line no-console
      console.error('[ErrorBoundary]', error, errorInfo);
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-2xl dark:bg-red-950/40">
            ⚠️
          </div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Terjadi kendala pada halaman ini
          </h2>
          <p className="max-w-sm text-sm text-slate-500 dark:text-slate-400">
            Maaf, sistem sedang mengalami gangguan. Silakan muat ulang halaman atau coba beberapa saat lagi.
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 rounded-lg bg-pospay px-4 py-2 text-sm font-semibold text-white hover:bg-pospay-700"
          >
            Muat Ulang
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
