import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, apiError } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Spinner } from '../components/ui';
import { Icon } from '../components/Icons';

export default function DispensationApply() {
  const navigate = useNavigate();
  const toast = useToast();

  const [loadingProfile, setLoadingProfile] = useState(true);
  const [loadingBills, setLoadingBills] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Gunakan ref untuk memastikan pengambilan data dan update loading dijalankan tepat sekali
  const hasFetched = useRef(false);

  const [student, setStudent] = useState({
    fullName: '—',
    nis: '—',
    className: '—',
  });

  const [bills, setBills] = useState([]);
  const [form, setForm] = useState({
    parentName: '',
    parentRelation: '',
    parentPhone: '', // Kolom input No. HP Orang Tua/Wali
    dispensationType: 'Keringanan Tagihan',
    billId: '',
    amount: '',
    reason: '',
  });

  const loadData = useCallback(async () => {
    if (hasFetched.current) return;
    hasFetched.current = true;

    setLoadingProfile(true);
    setLoadingBills(true);
    const startFetch = Date.now();

    try {
      const [profileRes, billsRes] = await Promise.allSettled([
        api.get('/auth/me'),
        api.get('/bills/my-bills'), // Mengambil data tagihan terbaru yang berhasil ditambahkan
      ]);

      if (profileRes.status === 'fulfilled') {
        const uData = profileRes.value.data?.data;
        setStudent({
          fullName: uData?.fullName || uData?.student?.fullName || '—',
          nis: uData?.username || uData?.student?.nis || '—',
          className: uData?.student?.schoolClass?.name || '—',
        });
      }

      if (billsRes.status === 'fulfilled') {
        const rawBills = billsRes.value.data?.data || [];
        setBills(Array.isArray(rawBills) ? rawBills : []);
      }
    } catch (err) {
      toast.error('Gagal memuat data dispensasi.');
    } finally {
      // Memastikan proses loading update berjalan sekali selama tepat 2 detik (2000 ms)
      const elapsed = Date.now() - startFetch;
      const remainingTime = Math.max(0, 2000 - elapsed);

      setTimeout(() => {
        setLoadingProfile(false);
        setLoadingBills(false);
      }, remainingTime);
    }
  }, [toast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.billId) {
      toast.error('Silakan pilih tagihan yang ingin diajukan.');
      return;
    }
    if (!form.amount || Number(form.amount) <= 0) {
      toast.error('Masukkan jumlah pengajuan yang valid.');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/dispensations', {
        billId: form.billId,
        parentName: form.parentName,
        parentRelation: form.parentRelation,
        parentPhone: form.parentPhone,
        type: form.dispensationType,
        amount: Number(form.amount),
        reason: form.reason,
      });

      toast.success('Pengajuan dispensasi berhasil dikirim.');
      navigate('/tagihan');
    } catch (err) {
      toast.error(apiError(err) || 'Gagal mengirim pengajuan dispensasi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-12">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 sm:text-3xl">
          Ajukan Dispensasi Siswa
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Ajukan dispensasi untuk keringanan atau penyesuaian tagihan siswa.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* BAGIAN 1: INFORMASI SISWA */}
        <div className="rounded-2xl border border-slate-100 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-pospay text-sm font-bold text-white dark:bg-blue-600">
              1
            </span>
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
              Informasi Siswa
            </h2>
          </div>

          {loadingProfile ? (
            <div className="flex h-32 items-center justify-center">
              <Spinner size={32} />
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Nama Siswa
                  </label>
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    <Icon.User width={16} height={16} className="text-slate-400" />
                    <span className="truncate">{student.fullName}</span>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    NIS
                  </label>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-mono font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {student.nis}
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Kelas
                  </label>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    {student.className}
                  </div>
                </div>
              </div>

              {/* Grid Form Orang Tua & No HP */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Nama Orang Tua/Wali
                  </label>
                  <input
                    type="text"
                    required
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    placeholder="Masukkan nama orang tua/wali"
                    value={form.parentName}
                    onChange={(e) => setForm({ ...form, parentName: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    Hubungan
                  </label>
                  <select
                    required
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    value={form.parentRelation}
                    onChange={(e) => setForm({ ...form, parentRelation: e.target.value })}
                  >
                    <option value="">Pilih hubungan</option>
                    <option value="Ayah">Ayah</option>
                    <option value="Ibu">Ibu</option>
                    <option value="Wali">Wali</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                    No. HP Orang Tua/Wali
                  </label>
                  <input
                    type="text"
                    required
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    placeholder="Contoh: 081234567890"
                    value={form.parentPhone}
                    onChange={(e) => setForm({ ...form, parentPhone: e.target.value.replace(/\D/g, '') })}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* BAGIAN 2: INFORMASI DISPENSASI */}
        <div className="rounded-2xl border border-slate-100 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-pospay text-sm font-bold text-white dark:bg-blue-600">
              2
            </span>
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
              Informasi Dispensasi
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Jenis Dispensasi
              </label>
              <select
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                value={form.dispensationType}
                onChange={(e) => setForm({ ...form, dispensationType: e.target.value })}
              >
                <option value="Keringanan Tagihan">Keringanan Tagihan</option>
                <option value="Penyesuaian Waktu">Penyesuaian Waktu Pembayaran</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Tagihan yang Diajukan
              </label>
              {loadingBills ? (
                <div className="flex h-10 items-center px-3 text-xs text-slate-400">
                  Memuat daftar tagihan baru...
                </div>
              ) : (
                <select
                  required
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  value={form.billId}
                  onChange={(e) => setForm({ ...form, billId: e.target.value })}
                >
                  <option value="">
                    {bills.length === 0 ? 'Belum ada tagihan tersedia' : 'Pilih tagihan yang ingin diajukan'}
                  </option>
                  {bills.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title || b.feeType?.name || 'Tagihan'} - Rp {Number(b.remainingAmount || b.amount || 0).toLocaleString('id-ID')}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Jumlah yang Diajukan (Rp)
              </label>
              <input
                type="number"
                required
                min="1"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                placeholder="Masukkan jumlah nominal keringanan"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Alasan Pengajuan
              </label>
              <textarea
                required
                rows={3}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-pospay dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                placeholder="Jelaskan alasan pengajuan dispensasi secara mendetail..."
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </div>
          </div>
        </div>

        {/* Tombol Aksi */}
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={() => navigate('/tagihan')}
            className="rounded-xl border border-slate-200 px-5 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={submitting}
          >
            Batal
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-2 rounded-xl bg-pospay px-6 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-pospay-700 disabled:opacity-50"
            disabled={submitting}
          >
            {submitting ? (
              <>
                <Spinner size={16} className="text-white" /> Mengirim...
              </>
            ) : (
              'Kirim Pengajuan'
            )}
          </button>
        </div>
      </form>
    </div>
  );
}