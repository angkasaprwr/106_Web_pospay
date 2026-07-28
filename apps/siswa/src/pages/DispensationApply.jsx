import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Icon } from '../components/Icons';

const CARD = 'rounded-[20px] border border-[#E5E7EB] bg-white shadow-[0_18px_45px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900';
const CONTROL =
  'h-[52px] w-full rounded-xl border border-[#DCE3EF] bg-white px-4 text-[15px] font-medium text-[#1E293B] shadow-[inset_0_1px_0_rgba(255,255,255,0.7)] transition duration-200 placeholder:text-[#94A3B8] hover:border-[#C7D2FE] focus:border-[#2563EB] focus:outline-none focus:ring-4 focus:ring-[#2563EB]/15 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:ring-blue-500/20';
const READONLY =
  'h-[52px] w-full rounded-xl border border-[#DCE3EF] bg-[#F8FAFC] px-4 text-[15px] font-semibold text-[#1E293B] transition duration-200 focus:border-[#2563EB] focus:outline-none focus:ring-4 focus:ring-[#2563EB]/15 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100';
const HELPER = 'mt-2 text-xs font-medium text-[#64748B] dark:text-slate-400';

const HUBUNGAN_OPTIONS = ['Ayah', 'Ibu', 'Wali'];
const JENIS_DISPENSASI = [
  { value: 'DISCOUNT', label: 'Keringanan Tagihan' },
  { value: 'POSTPONE', label: 'Penundaan Pembayaran' },
  { value: 'WAIVER', label: 'Pembebasan Tagihan' },
];

function formatClassLabel(name) {
  if (!name) return '—';
  const roman = { 7: 'VII', 8: 'VIII', 9: 'IX' };
  const m = String(name).match(/^(\d)\s*(.*)$/);
  if (!m) return name;
  const grade = roman[Number(m[1])] || m[1];
  const section = m[2] || '';
  return section ? `${grade} ${section}`.trim() : grade;
}

function SectionBadge({ num, title }) {
  return (
    <div className="mb-5 flex items-center gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2563EB] text-sm font-bold leading-none text-white shadow-[0_8px_18px_rgba(37,99,235,0.25)]">
        {num}
      </span>
      <h2 className="text-base font-bold tracking-[-0.01em] text-[#1E293B] dark:text-slate-100">{title}</h2>
    </div>
  );
}

function FieldLabel({ children, htmlFor }) {
  return (
    <label htmlFor={htmlFor} className="mb-2 block text-sm font-semibold text-[#0F1F5F] dark:text-slate-200">
      {children}
    </label>
  );
}

function SkeletonLoading() {
  return (
    <div className="animate-pulse space-y-8" aria-label="Memuat formulir dispensasi">
      {[1, 2, 3].map((section) => (
        <div key={section} className="space-y-5">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-slate-200 dark:bg-slate-700" />
            <div className="h-5 w-48 rounded bg-slate-200 dark:bg-slate-700" />
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
            <div className="h-[52px] rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-[52px] rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-[52px] rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function DispensationApply() {
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState({
    parentName: '',
    relation: '',
    contactParentName: '',
    dispType: 'DISCOUNT',
    billId: '',
    amount: '',
    reason: '',
  });

  useEffect(() => {
    let active = true;
    const startedAt = Date.now();

    api.get('/auth/me')
      .then(({ data }) => {
        if (active) setProfile(data.data);
      })
      .catch(() => {})
      .finally(() => {
        const remaining = Math.max(0, 2000 - (Date.now() - startedAt));
        window.setTimeout(() => {
          if (active) setLoading(false);
        }, remaining);
      });

    return () => {
      active = false;
    };
  }, []);

  const displayName = profile?.fullName || user?.fullName || '—';
  const nis = profile?.username || user?.username || '—';
  const classLabel = formatClassLabel(profile?.student?.schoolClass?.name);
  const reasonLen = form.reason.length;
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const handleSubmit = (e) => {
    e.preventDefault();
    toast.info('Pengajuan dispensasi akan terkirim ke bendahara setelah uji CRUD selesai di portal siswa dan bendahara.');
  };

  return (
    <div className="-mx-4 -my-6 min-h-[calc(100vh-68px)] bg-[#F8FAFC] px-4 py-7 sm:-mx-6 sm:px-6 dark:bg-slate-950">
      <div className="mx-auto max-w-[1480px]">
        <div className="mb-6 flex flex-col gap-5 md:flex-row md:items-start">
          <Link
            to="/tagihan"
            className="inline-flex h-[52px] w-fit items-center justify-center gap-3 rounded-xl border border-[#DCE3EF] bg-white px-5 text-[15px] font-semibold text-[#0F1F5F] shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-[#2563EB] hover:text-[#2563EB] hover:shadow-md focus:outline-none focus:ring-4 focus:ring-[#2563EB]/15 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <Icon.ArrowLeft width={20} height={20} />
            Kembali
          </Link>

          <div>
            <h1 className="text-[30px] font-extrabold leading-tight tracking-[-0.03em] text-[#0F1F5F] sm:text-[32px]">
              Ajukan Dispensasi Siswa
            </h1>
            <p className="mt-2 text-base font-medium text-[#64748B]">
              Ajukan dispensasi untuk keringanan atau penyesuaian tagihan siswa.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className={`${CARD} overflow-hidden`}>
          <div className="p-5 sm:p-7 lg:p-8">
            {loading ? (
              <SkeletonLoading />
            ) : (
              <div className="divide-y divide-[#E5E7EB] dark:divide-slate-700">
                <section className="pb-8">
                  <SectionBadge num={1} title="Informasi Siswa" />
                  <div className="grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
                    <div>
                      <FieldLabel htmlFor="student-name">Nama Siswa</FieldLabel>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#0F1F5F]">
                          <Icon.User width={18} height={18} />
                        </span>
                        <input id="student-name" type="text" readOnly value={displayName} className={`${READONLY} pl-12`} />
                      </div>
                    </div>
                    <div>
                      <FieldLabel htmlFor="student-nis">NIS</FieldLabel>
                      <input id="student-nis" type="text" readOnly value={nis} className={READONLY} />
                    </div>
                    <div>
                      <FieldLabel htmlFor="student-class">Kelas</FieldLabel>
                      <input id="student-class" type="text" readOnly value={classLabel} className={READONLY} />
                    </div>
                    <div>
                      <FieldLabel htmlFor="parent-name">Nama Orang Tua/Wali</FieldLabel>
                      <input id="parent-name" type="text" value={form.parentName} onChange={set('parentName')} placeholder="Contoh: Budi Santoso" className={CONTROL} />
                    </div>
                    <div>
                      <FieldLabel htmlFor="relation">Hubungan</FieldLabel>
                      <div className="relative">
                        <select id="relation" value={form.relation} onChange={set('relation')} className={`${CONTROL} appearance-none pr-11`}>
                          <option value="">Pilih hubungan</option>
                          {HUBUNGAN_OPTIONS.map((h) => <option key={h} value={h}>{h}</option>)}
                        </select>
                        <Icon.ChevronRight width={18} height={18} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-[#0F1F5F]" />
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#2563EB] bg-white p-3 shadow-[0_8px_20px_rgba(37,99,235,0.08)]">
                      <FieldLabel htmlFor="contact-parent">Nama Orang Tua yang Dapat Dihubungi</FieldLabel>
                      <div className="relative">
                        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#0F1F5F]"><Icon.Phone width={18} height={18} /></span>
                        <input id="contact-parent" type="text" value={form.contactParentName} onChange={set('contactParentName')} placeholder="Contoh: Siti Nurhayati (Ibu)" className={`${CONTROL} pl-12`} />
                      </div>
                      <p className={HELPER}>Nama orang tua/wali yang akan dihubungi terkait pengajuan ini.</p>
                    </div>
                  </div>
                </section>

                <section className="py-8">
                  <SectionBadge num={2} title="Informasi Dispensasi" />
                  <div className="grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-3">
                    <div><FieldLabel htmlFor="disp-type">Jenis Dispensasi</FieldLabel><Select id="disp-type" value={form.dispType} onChange={set('dispType')}>{JENIS_DISPENSASI.map((j) => <option key={j.value} value={j.value}>{j.label}</option>)}</Select></div>
                    <div><FieldLabel htmlFor="bill-id">Tagihan yang Diajukan</FieldLabel><Select id="bill-id" value={form.billId} onChange={set('billId')}><option value="">Belum ada tagihan tersedia</option></Select><p className={HELPER}>Pilih tagihan yang ingin diajukan dispensasi.</p></div>
                    <div><FieldLabel htmlFor="amount">Jumlah yang Diajukan</FieldLabel><div className="relative"><span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-[#0F1F5F]">Rp</span><input id="amount" type="text" inputMode="numeric" value={form.amount} onChange={set('amount')} placeholder="0" className={`${CONTROL} pl-12`} /></div><p className={HELPER}>Masukkan jumlah keringanan yang diajukan.</p></div>
                  </div>
                  <div className="mt-6"><FieldLabel htmlFor="reason">Alasan Pengajuan</FieldLabel><div className="relative"><textarea id="reason" value={form.reason} onChange={set('reason')} maxLength={500} placeholder="Jelaskan alasan pengajuan dispensasi secara jelas dan singkat..." className={`${CONTROL} min-h-[140px] resize-none py-4 pr-20 leading-relaxed`} /><span className="absolute bottom-3 right-4 text-xs font-semibold text-[#64748B]">{reasonLen}/500</span></div></div>
                </section>

                <section className="pt-8">
                  <SectionBadge num={3} title="Persetujuan Orang Tua/Wali" />
                  <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
                    <div><p className="mb-3 text-sm font-medium text-[#0F1F5F]">Saya yang bertanda tangan di bawah ini:</p><div className="rounded-xl border border-[#DCE3EF] bg-white p-5 shadow-sm"><InfoRow label="Nama" value={form.parentName || '—'} /><InfoRow label="No. HP" value="—" /><InfoRow label="Email" value="—" /></div></div>
                    <div><p className="mb-3 text-sm font-medium leading-relaxed text-[#64748B]">Menyatakan bahwa informasi yang saya berikan adalah benar dan saya mengajukan dispensasi ini dengan penuh tanggung jawab.</p><div className="rounded-xl border border-[#DCE3EF] bg-white p-4"><p className="text-sm font-semibold text-[#0F1F5F]">Tanda Tangan Digital</p><div className="flex h-[178px] items-center justify-center"><svg viewBox="0 0 360 100" className="h-24 w-full max-w-sm text-slate-950" fill="none" aria-hidden="true"><path d="M42 62C78 18 138 16 119 49C103 77 54 100 68 78C82 56 158 45 146 72C140 85 161 79 181 58C170 81 191 81 218 52C205 75 222 75 248 54C268 39 282 42 306 42" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg></div><button type="button" disabled className="ml-auto flex items-center gap-2 text-sm font-bold text-[#2563EB] opacity-90 transition duration-200 hover:text-[#1D4ED8]"><Icon.RefreshCw width={16} height={16} />Ulangi Tanda Tangan</button></div><p className={HELPER}>Silakan tanda tangan Anda di area di atas menggunakan mouse, trackpad, atau layar sentuh.</p></div>
                  </div>
                </section>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-5 border-t border-[#E5E7EB] bg-white px-5 py-5 sm:px-7 lg:flex-row lg:items-center lg:justify-between lg:px-8 dark:border-slate-700 dark:bg-slate-900">
            <p className="flex items-center gap-3 text-sm font-medium text-[#0F1F5F] dark:text-slate-300"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#EFF6FF] text-[#2563EB]"><Icon.Shield width={19} height={19} /></span>Data pengajuan dispensasi akan diverifikasi oleh pihak sekolah.</p>
            <div className="flex flex-col gap-3 sm:flex-row lg:justify-end"><button type="button" onClick={() => navigate('/tagihan')} className="h-[52px] min-w-40 rounded-xl border border-[#DCE3EF] bg-white px-7 text-[15px] font-bold text-[#0F1F5F] transition duration-200 hover:-translate-y-0.5 hover:border-[#2563EB] hover:bg-[#F8FAFC] focus:outline-none focus:ring-4 focus:ring-[#2563EB]/15">Batal</button><button type="submit" className="inline-flex h-[52px] min-w-56 items-center justify-center gap-3 rounded-xl bg-[#2563EB] px-7 text-[15px] font-bold text-white shadow-[0_14px_28px_rgba(37,99,235,0.24)] transition duration-200 hover:-translate-y-0.5 hover:bg-[#1D4ED8] focus:outline-none focus:ring-4 focus:ring-[#2563EB]/25"><Icon.Send width={19} height={19} />Kirim Pengajuan</button></div>
          </div>
        </form>
      </div>
    </div>
  );
}

function Select({ id, value, onChange, children }) {
  return <div className="relative"><select id={id} value={value} onChange={onChange} className={`${CONTROL} appearance-none pr-11`}>{children}</select><Icon.ChevronRight width={18} height={18} className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rotate-90 text-[#0F1F5F]" /></div>;
}

function InfoRow({ label, value }) {
  return <p className="grid grid-cols-[120px_10px_1fr] py-1.5 text-[15px] font-semibold text-[#0F1F5F]"><span>{label}</span><span>:</span><span>{value}</span></p>;
}
