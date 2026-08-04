import { useEffect, useRef, useState, useCallback } from 'react';
import { api, apiError, isSessionError } from '../lib/api';
import { PageHeader, Spinner } from '../components/ui';
import { Icon } from '../components/Icons';

const INITIAL_MESSAGE = {
  role: 'ASSISTANT',
  content:
    'Halo! Saya asisten keuangan sekolah. Tanyakan apa saja seputar tagihan, pembayaran, atau dispensasi. Ketik "hubungi bendahara" untuk berbicara dengan petugas.',
};

const GENERIC_ERROR = 'Maaf, sistem sedang mengalami gangguan. Silakan coba beberapa saat lagi.';
const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRY = 2;

// Logging hanya untuk mode development (Vite) — detail teknis tidak ditampilkan ke pengguna.
const isDev = import.meta.env.DEV;
const devLog = (msg, ...args) => {
  if (isDev) console.debug(`[Chatbot] ${msg}`, ...args);
};

export default function Help() {
  const [messages, setMessages] = useState([INITIAL_MESSAGE]);
  const [input, setInput] = useState('');
  const [sessionId, setSessionId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState(null);
  const [submitError, setSubmitError] = useState(null);
  const endRef = useRef();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    api
      .get('/chatbot/status')
      .then(({ data }) => setStatus(data?.data || null))
      .catch((e) => devLog('status fetch failed', e));
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Scroll otomatis ke pesan terbaru — aman karena menggunakan optional chaining.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, loading]);

  const safeContent = (content) => (typeof content === 'string' ? content : GENERIC_ERROR);

  const appendMessage = useCallback((msg) => {
    setMessages((prev) => [...prev, msg]);
  }, []);

  const sendWithRetry = useCallback(
    async (text, sessionIdRef, retriesLeft = MAX_RETRY) => {
      const payload = { message: text };
      if (sessionIdRef.current) payload.sessionId = sessionIdRef.current;

      // Gunakan controller agar request bisa dihentikan saat timeout/retry.
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const { data } = await api.post('/chatbot/message', payload, {
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const result = data?.data;
        const nextSessionId = result?.sessionId;

        // Simpan sessionId untuk percakapan lanjutan.
        if (nextSessionId) sessionIdRef.current = nextSessionId;

        // Status human handover → frontend tetap menampilkan pesan yang informatif.
        if (result?.status === 'HUMAN' || result?.status === 'WAITING_HUMAN') {
          const reply =
            result?.message?.content ||
            'Mohon tunggu sebentar, pertanyaan Anda akan dijawab oleh bendahara. Anda dapat terus menuliskan pertanyaan di sini.';
          return { content: reply, metadata: { waitingHuman: true } };
        }

        // Normal: balasan AI tersedia.
        const content = result?.message?.content;
        if (!content) {
          // Backend sukses tetapi tidak ada isi balasan → fallback.
          return { content: GENERIC_ERROR, metadata: { emptyReply: true } };
        }
        return { content, metadata: {} };
      } catch (err) {
        clearTimeout(timeoutId);
        // Jangan retry apabila request dibatalkan karena komponen unmount.
        if (!mountedRef.current) throw err;

        // Abort (timeout) atau error jaringan / 5xx → coba lagi.
        const retryable =
          err?.code === 'ERR_CANCELED' ||
          err?.code === 'ERR_NETWORK' ||
          (err?.response && err.response.status >= 500) ||
          !err?.response;

        if (retryable && retriesLeft > 0) {
          devLog('retry remaining', retriesLeft);
          return sendWithRetry(text, sessionIdRef, retriesLeft - 1);
        }
        throw err;
      }
    },
    [],
  );

  const send = async (e) => {
    e?.preventDefault();
    const text = (input || '').trim();
    if (!text) return;
    if (loading) return;

    setInput('');
    setSubmitError(null);
    // Tampilkan pesan pengguna segera di area percakapan.
    appendMessage({ role: 'USER', content: text });
    setLoading(true);

    const sessionIdRef = { current: sessionId };
    try {
      const { content, metadata } = await sendWithRetry(text, sessionIdRef);
      if (mountedRef.current) {
        setSessionId(sessionIdRef.current);
        appendMessage({ role: 'ASSISTANT', content: safeContent(content) });
        if (metadata?.waitingHuman) {
          setSubmitError('Percakapan dialihkan ke bendahara. Tunggu balasan pada jam kerja.');
        }
      }
    } catch (err) {
      devLog('send failed', err);
      if (mountedRef.current) {
        if (isSessionError(err)) {
          // Session berakhir (token tidak valid) — halaman akan dialihkan ke login oleh interceptor.
          return;
        }
        const message = apiError(err, GENERIC_ERROR);
        appendMessage({ role: 'ASSISTANT', content: safeContent(message || GENERIC_ERROR) });
        setSubmitError('Gagal mengirim pesan. Silakan coba lagi.');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  const isHuman = status?.workingHoursOpen === true;

  return (
    <div>
      <PageHeader title="Bantuan" subtitle="Chatbot asisten keuangan" />
      {status && (
        <div
          className={`mb-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${
            isHuman
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
              : 'bg-slate-100 text-slate-500 dark:bg-slate-800'
          }`}
        >
          <Icon.Clock width={14} height={14} />
          {isHuman ? 'Bendahara sedang dalam jam kerja' : 'Di luar jam kerja — bot tetap siap membantu'}
        </div>
      )}

      <div className="card flex h-[65vh] flex-col">
        <div className="flex-1 space-y-3 overflow-y-auto scrollbar-thin p-4">
          {messages.map((m, i) => (
            <div key={`${m.role}-${i}`} className={`flex ${m.role === 'USER' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[80%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm ${
                  m.role === 'USER'
                    ? 'bg-brand-600 text-white'
                    : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                }`}
              >
                {safeContent(m.content)}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-2xl bg-slate-100 px-4 py-2 dark:bg-slate-800">
                <Spinner size={16} />
                <span className="text-xs text-slate-500 dark:text-slate-400">Mengetik...</span>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {submitError && (
          <div className="flex items-center gap-2 border-t border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
            <Icon.Info width={14} height={14} className="shrink-0" />
            <span className="flex-1">{submitError}</span>
          </div>
        )}

        <form onSubmit={send} className="flex gap-2 border-t border-slate-200 p-3 dark:border-slate-800">
          <input
            className="input flex-1"
            placeholder="Ketik pertanyaan..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={loading}
          />
          <button type="submit" className="btn-primary" disabled={loading || !input.trim()}>
            {loading ? <Spinner size={18} className="text-white" /> : <Icon.Send width={18} height={18} />}
          </button>
        </form>
      </div>
    </div>
  );
}
