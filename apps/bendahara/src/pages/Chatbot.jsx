import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, apiError } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Spinner, Modal, Field, EmptyState, ConfirmDialog } from '../components/ui';
import { Icon } from '../components/Icons';
import ChatInboxTab from '../components/chatbot/ChatInboxTab';
import { deleteOnce } from '../lib/deleteOnce';

const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const TABS = [
  { id: 'chat', label: 'Chat', icon: Icon.Chat },
  { id: 'qa', label: 'Kelola Pertanyaan & Jawaban', icon: Icon.Info },
  { id: 'hours', label: 'Pengaturan Jam Kerja', icon: Icon.Clock },
];

export default function Chatbot() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const initialTab = TABS.some((t) => t.id === tabParam) ? tabParam : 'chat';
  const [tab, setTab] = useState(initialTab);

  const selectTab = (id) => {
    setTab(id);
    if (id === 'chat') {
      searchParams.delete('tab');
    } else {
      searchParams.set('tab', id);
    }
    setSearchParams(searchParams, { replace: true });
  };

  useEffect(() => {
    if (TABS.some((t) => t.id === tabParam) && tabParam !== tab) {
      setTab(tabParam);
    }
  }, [tabParam]); // eslint-disable-line

  return (
    <div className="mx-auto max-w-[1600px] space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-pospay sm:text-3xl dark:text-blue-400">Chatbot</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Kelola percakapan siswa, pertanyaan & jawaban, serta jam kerja layanan chatbot.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const IconC = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium transition ${
                active
                  ? 'bg-pospay text-white shadow-sm'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-pospay/30 hover:text-pospay dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-blue-500/40 dark:hover:text-blue-400'
              }`}
            >
              <IconC width={18} height={18} />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'chat' && <ChatInboxTab onNavigateTab={selectTab} />}
      {tab === 'qa' && <QAManager />}
      {tab === 'hours' && <WorkingHours />}

      <Link
        to="/chatbot"
        className="fixed bottom-6 right-6 z-20 flex items-center gap-2 rounded-full bg-pospay px-5 py-3 text-sm font-semibold text-white shadow-lg hover:bg-pospay-700"
      >
        <Icon.Chat width={20} height={20} />
        <span className="hidden sm:inline">Butuh bantuan? Tanya lewat Chatbot</span>
      </Link>
    </div>
  );
}

function QAManager() {
  const toast = useToast();
  const [subTab, setSubTab] = useState('qa');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState({ question: '', answer: '', keywords: '', category: '', isActive: true });
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [adminTools, setAdminTools] = useState([]);
  const [toolForm, setToolForm] = useState({ name: '', args: '{}', studentId: '' });
  const [toolResult, setToolResult] = useState(null);
  const [toolLoading, setToolLoading] = useState(false);
  const selectedTool = adminTools.find((tool) => tool.name === toolForm.name);

  const renderParameters = (parameters) => {
    const props = parameters?.properties || {};
    const names = Object.keys(props);
    if (names.length === 0) {
      return <p className="text-sm text-slate-500">Tidak ada parameter.</p>;
    }
    return (
      <div className="space-y-2">
        {names.map((key) => {
          const prop = props[key];
          return (
            <div key={key} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-slate-800">{key}</p>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{prop.type || 'any'}</span>
              </div>
              {prop.description && <p className="mt-1 text-sm text-slate-600">{prop.description}</p>}
              {prop.enum && Array.isArray(prop.enum) && (
                <p className="mt-1 text-xs text-slate-500">Pilihan: {prop.enum.join(', ')}</p>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const load = async () => {
    setLoading(true);
    try {
      const [qaRes, toolsRes] = await Promise.all([
        api.get('/chatbot/qa'),
        api.get('/chatbot/tools'),
      ]);
      setItems(qaRes.data.data);
      setAdminTools(toolsRes.data.data || []);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []); // eslint-disable-line

  const saveQa = async () => {
    setSaving(true);
    try {
      if (modal.mode === 'create') await api.post('/chatbot/qa', form);
      else await api.patch(`/chatbot/qa/${modal.data.id}`, form);
      toast.success('Tersimpan');
      setModal(null);
      load();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };

  

  const del = async () => {
    if (!confirm?.id || saving) return;
    setSaving(true);
    try {
      await deleteOnce(`chatbot:${confirm.type}:${confirm.id}`, async () => {
        if (confirm.type === 'qa') await api.delete(`/chatbot/qa/${confirm.id}`);
      });
      toast.success('Data dihapus permanen');
      setConfirm(null);
      load();
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSubTab('qa')}
          className={`rounded-lg px-4 py-2 text-sm font-medium ${subTab === 'qa' ? 'bg-pospay text-white' : 'border border-slate-200 bg-white text-slate-600'}`}
        >
          Pertanyaan & Jawaban
        </button>
      </div>

      {subTab === 'qa' && (
        <div>
          <div className="mb-3 flex justify-between flex-wrap gap-3">
            <button
              type="button"
              className="inline-flex items-center gap-2 rounded-lg bg-pospay px-4 py-2 text-sm font-medium text-white hover:bg-pospay-700"
              onClick={() => { setForm({ question: '', answer: '', keywords: '', category: '', isActive: true }); setModal({ mode: 'create' }); }}
            >
              <Icon.Plus width={18} height={18} /> Tambah Q&A
            </button>
          </div>
          <div className="rounded-xl border border-slate-100 bg-white shadow-sm">
            {loading ? (
              <div className="flex h-40 items-center justify-center"><Spinner size={32} /></div>
            ) : items.length === 0 ? (
              <EmptyState title="Belum ada Q&A" icon={Icon.Chat} />
            ) : (
              <div className="divide-y divide-slate-100">
                {items.map((q) => (
                  <div key={q.id} className="flex items-start justify-between gap-4 p-4">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900">{q.question}</p>
                      <p className="mt-0.5 text-sm text-slate-500">{q.answer}</p>
                      {q.category && <span className="mt-1 inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{q.category}</span>}
                    </div>
                    <div className="flex gap-1">
                      <button type="button" onClick={() => { setForm({ ...q }); setModal({ mode: 'edit', data: q }); }} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-50"><Icon.Edit width={16} height={16} /></button>
                      <button type="button" onClick={() => setConfirm({ type: 'qa', id: q.id })} className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"><Icon.Trash width={16} height={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <Modal
        open={!!modal && (modal.mode === 'create' || modal.mode === 'edit')}
        onClose={() => setModal(null)}
        title={modal?.mode === 'create' ? 'Tambah Q&A' : 'Edit Q&A'}
        footer={(
          <>
            <button type="button" className="btn-secondary" onClick={() => setModal(null)}>Batal</button>
            <button type="button" className="btn-primary" onClick={saveQa} disabled={saving}>{saving ? <Spinner size={16} className="text-white" /> : 'Simpan'}</button>
          </>
        )}
      >
        <div className="space-y-3">
          <Field label="Pertanyaan" required><input className="input" value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} /></Field>
          <Field label="Jawaban" required><textarea className="input" rows={3} value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} /></Field>
          <Field label="Kata Kunci"><input className="input" placeholder="spp, bayar, transfer" value={form.keywords || ''} onChange={(e) => setForm({ ...form, keywords: e.target.value })} /></Field>
          <Field label="Kategori"><input className="input" value={form.category || ''} onChange={(e) => setForm({ ...form, category: e.target.value })} /></Field>
        </div>
      </Modal>

      <div className="mt-6 rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
        <h3 className="mb-2 text-sm font-semibold">Tool Runner (Uji Fungsi Chatbot)</h3>
        <p className="text-xs text-slate-500">Jalankan fungsi admin yang diizinkan. Pilih tool, isi argumen JSON, dan jalankan.</p>
        <div className="mt-3 grid gap-3">
          <div>
            <label className="text-xs font-semibold text-slate-600">Tool</label>
            <select className="input w-full" value={toolForm.name} onChange={(e) => setToolForm({ ...toolForm, name: e.target.value })}>
              <option value="">Pilih tool</option>
              {adminTools.map((tool) => {
                const preview = tool.description?.split('.').shift()?.slice(0, 80) || tool.name;
                return (
                  <option key={tool.name} value={tool.name}>{tool.name} — {preview}{preview.length === 80 ? '...' : ''}</option>
                );
              })}
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-600">Student ID (opsional)</label>
            <input className="input w-full" placeholder="studentId" value={toolForm.studentId} onChange={(e) => setToolForm({ ...toolForm, studentId: e.target.value })} />
          </div>
          <div>
            <label className="text-xs font-semibold text-slate-600">Args JSON</label>
            <textarea
              className="input w-full"
              rows={4}
              placeholder='{"limit": 5}'
              value={toolForm.args}
              onChange={(e) => setToolForm({ ...toolForm, args: e.target.value })}
            />
          </div>
          {selectedTool && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              <p className="font-semibold">Deskripsi</p>
              <p className="mt-1 whitespace-pre-line">{selectedTool.description}</p>
              <div className="mt-3">
                <p className="font-semibold">Parameter</p>
                {renderParameters(selectedTool.parameters)}
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={toolLoading || !toolForm.name}
              onClick={async () => {
                setToolLoading(true);
                try {
                  const args = JSON.parse(toolForm.args || '{}');
                  const payload = { name: toolForm.name, args, studentId: toolForm.studentId || undefined };
                  const res = await api.post('/chatbot/run-tool', payload);
                  toast.success('Tool executed');
                  setToolResult(res.data.data);
                } catch (e) {
                  toast.error(apiError(e));
                  setToolResult(null);
                } finally {
                  setToolLoading(false);
                }
              }}
            >
              {toolLoading ? <Spinner size={16} /> : 'Run'}
            </button>
            <button type="button" className="btn-secondary" onClick={() => { setToolForm({ name: '', args: '{}', studentId: '' }); setToolResult(null); }}>
              Reset
            </button>
          </div>
          {toolResult && (
            <div className="rounded border border-slate-100 bg-slate-50 p-3 text-sm">
              <pre className="whitespace-pre-wrap">{JSON.stringify(toolResult, null, 2)}</pre>
            </div>
          )}

          <div className="mt-6 rounded-lg border border-slate-100 bg-white p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">Daftar tool admin</p>
                <p className="text-xs text-slate-500">Hanya tool yang dapat dijalankan dari admin tool runner.</p>
              </div>
            </div>
            {adminTools.length === 0 ? (
              <p className="text-sm text-slate-500">Belum ada tool admin yang tersedia.</p>
            ) : (
              <div className="grid gap-3">
                {adminTools.map((tool) => (
                  <div key={tool.name} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-semibold text-slate-900">{tool.name}</p>
                        <p className="text-sm text-slate-600">{tool.description}</p>
                      </div>
                      <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-600">adminRunnable</span>
                    </div>
                    <div className="mt-3">
                      <p className="text-sm font-semibold text-slate-800">Parameters</p>
                      {renderParameters(tool.parameters)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      
      <ConfirmDialog open={!!confirm} message="Hapus data ini?" onConfirm={del} onClose={() => setConfirm(null)} loading={saving} />
    </div>
  );
}

function WorkingHours() {
  const toast = useToast();
  const [hours, setHours] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);
  const [statusInfo, setStatusInfo] = useState(null);

  useEffect(() => {
    Promise.all([
      api.get('/chatbot/working-hours'),
      api.get('/chatbot/status'),
    ]).then(([wh, st]) => {
      const map = {};
      wh.data.data.forEach((h) => { map[h.dayOfWeek] = h; });
      const full = [1, 2, 3, 4, 5, 6, 0].map((d) => map[d] || { dayOfWeek: d, isOpen: false, openTime: '07:00', closeTime: '14:00' });
      setHours(full);
      setStatusInfo(st.data.data);
    }).catch((e) => toast.error(apiError(e))).finally(() => setLoading(false));
  }, []); // eslint-disable-line

  const update = (idx, patch) => setHours((h) => h.map((x, i) => (i === idx ? { ...x, ...patch } : x)));

  const save = async () => {
    setSaving(true);
    try {
      await api.put('/chatbot/working-hours', { hours });
      toast.success('Jam kerja disimpan');
      const { data } = await api.get('/chatbot/status');
      setStatusInfo(data.data);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSaving(false);
    }
  };

  const updateSourceOverride = async (target) => {
    setSavingOverride(true);
    try {
      const current = statusInfo?.sourceOverride || 'AUTO';
      const next = current === target ? 'AUTO' : target;
      const { data } = await api.patch('/chatbot/status', { sourceOverride: next });
      setStatusInfo(data.data);
      toast.success('Sumber jawaban diperbarui');
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setSavingOverride(false);
    }
  };

  if (loading) return <div className="flex h-40 items-center justify-center"><Spinner size={32} /></div>;

  const whSummary = statusInfo?.workingHours;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm lg:col-span-2">
        <h2 className="text-base font-semibold text-slate-900">Pengaturan Jam Kerja</h2>
        <p className="mt-1 text-sm text-slate-500">
          Atur jam ketersediaan bendahara untuk membalas chat siswa secara langsung.
        </p>
        <div className="mt-5 space-y-3">
          {hours.map((h, i) => (
            <div key={h.dayOfWeek} className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-100 bg-slate-50/50 px-4 py-3">
              <label className="flex w-28 items-center gap-2 text-sm font-medium text-slate-700">
                <input type="checkbox" checked={h.isOpen} onChange={(e) => update(i, { isOpen: e.target.checked })} className="rounded border-slate-300" />
                {DAYS[h.dayOfWeek]}
              </label>
              <input type="time" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm" value={h.openTime} onChange={(e) => update(i, { openTime: e.target.value })} disabled={!h.isOpen} />
              <span className="text-slate-400">—</span>
              <input type="time" className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm" value={h.closeTime} onChange={(e) => update(i, { closeTime: e.target.value })} disabled={!h.isOpen} />
            </div>
          ))}
        </div>
        <button type="button" className="mt-5 inline-flex items-center gap-2 rounded-lg bg-pospay px-5 py-2.5 text-sm font-medium text-white hover:bg-pospay-700" onClick={save} disabled={saving}>
          {saving ? <Spinner size={16} className="text-white" /> : 'Simpan Jam Kerja'}
        </button>
      </div>

      <div className="space-y-4">
        <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
          <p className="text-sm font-semibold text-slate-900">Status Saat Ini</p>
          <div className="mt-3 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-pospay">
              <Icon.Clock width={20} height={20} />
            </div>
            <div>
              <p className="font-medium text-slate-800">{whSummary?.label || '-'}</p>
              <p className="text-sm text-slate-500">{whSummary?.range || '-'}</p>
            </div>
            <span className={`ml-auto rounded-full px-2.5 py-1 text-xs font-semibold ${whSummary?.isOpen ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
              {whSummary?.isOpen ? 'Aktif' : 'Nonaktif'}
            </span>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {whSummary?.isOpen
              ? 'Saat jam operasional aktif, percakapan dijawab oleh Bendahara secara manual.'
              : 'Saat jam operasional nonaktif, Assistant (AI) aktif otomatis (Gemini 2.5 Flash + RAG).'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-slate-900">Sumber Jawaban</p>
              <p className="mt-1 text-xs text-slate-500">
                {statusInfo?.sourceOverride === 'AUTO'
                  ? `Otomatis berdasarkan jam kerja (${statusInfo?.answerSource || 'Menunggu'})`
                  : `Override manual: ${statusInfo?.sourceOverride === 'ASSISTANT' ? 'Assistant (AI)' : 'Admin (Bendahara)'}`}
              </p>
            </div>
            <div className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-600">
              {statusInfo?.sourceOverride === 'AUTO' ? 'Auto' : 'Manual'}
            </div>
          </div>
          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5 text-sm">
              <div className="flex items-center gap-3">
                <span className="text-slate-700">Assistant (AI)</span>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusInfo?.assistantActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                  {statusInfo?.assistantActive ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => updateSourceOverride('ASSISTANT')}
                disabled={savingOverride}
                title={statusInfo?.sourceOverride === 'ASSISTANT' ? 'Matikan override Assistant' : 'Nyalakan override Assistant'}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-pospay hover:text-pospay disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Icon.Power width={18} height={18} className={statusInfo?.sourceOverride === 'ASSISTANT' ? 'text-emerald-600' : 'text-slate-400'} />
              </button>
            </div>
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2.5 text-sm">
              <div className="flex items-center gap-3">
                <span className="text-slate-700">Admin (Bendahara)</span>
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusInfo?.adminActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                  {statusInfo?.adminActive ? 'Aktif' : 'Nonaktif'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => updateSourceOverride('ADMIN')}
                disabled={savingOverride}
                title={statusInfo?.sourceOverride === 'ADMIN' ? 'Matikan override Admin' : 'Nyalakan override Admin'}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-pospay hover:text-pospay disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Icon.Power width={18} height={18} className={statusInfo?.sourceOverride === 'ADMIN' ? 'text-emerald-600' : 'text-slate-400'} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
