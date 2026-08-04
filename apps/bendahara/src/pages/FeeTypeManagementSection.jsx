import { useEffect, useState, useCallback } from 'react';
import { api, apiError } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Spinner, Modal, Field, EmptyState, ConfirmDialog } from '../components/ui';
import { Icon } from '../components/Icons';
import { formatIDR } from '../lib/format';
import { FeeTypeBadge } from '../components/tagihan/shared';
import { deleteOnce } from '../lib/deleteOnce';

const emptyForm = {
  code: '',
  name: '',
  description: '',
  defaultAmount: '',
  isRecurring: true,
  isActive: true,
};

const MAX_FEE_DEFAULT_AMOUNT = 200000;
const MIN_FEE_DEFAULT_AMOUNT = 1;

/** Ambil hanya karakter angka dari input, buang format Rupiah (Rp, titik, koma). */
function feeAmountDigits(value) {
  return String(value || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
}

/** Format angka menjadi tampilan Rupiah Indonesia (contoh: 150000 -> "150.000"). */
function formatFeeAmountInput(value) {
  const digits = feeAmountDigits(value);
  if (!digits) return '';
  return Number(digits).toLocaleString('id-ID');
}

/**
 * Validasi real-time nominal default jenis tagihan:
 * - boleh kosong (dianggap 0 / tidak ditentukan, mempertahankan perilaku lama)
 * - jika diisi wajib bilangan bulat antara Rp1 dan Rp200.000
 */
function validateFeeAmount(raw) {
  const digits = feeAmountDigits(raw);
  if (!digits) return { valid: true, error: '' };
  const num = Number(digits);
  if (!Number.isInteger(num)) {
    return { valid: false, error: 'Nominal harus berupa bilangan bulat' };
  }
  if (num < MIN_FEE_DEFAULT_AMOUNT) {
    return { valid: false, error: `Nominal minimal Rp${MIN_FEE_DEFAULT_AMOUNT.toLocaleString('id-ID')}.` };
  }
  if (num > MAX_FEE_DEFAULT_AMOUNT) {
    return { valid: false, error: 'Nominal jenis tagihan tidak boleh melebihi Rp200.000.' };
  }
  return { valid: true, error: '' };
}

export default function FeeTypeManagementSection({ onFeeTypesChange }) {
  const toast = useToast();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [amountError, setAmountError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);

  const handleAmountChange = (raw) => {
    const { valid, error } = validateFeeAmount(raw);
    setAmountError(valid ? '' : error);
    // Simpan berupa digit murni (tanpa format) agar nilai yang dikirim ke API tetap angka.
    setForm({ ...form, defaultAmount: feeAmountDigits(raw) });
  };

  const loadFeeTypes = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/masterdata/fee-types');
      const list = data.data || [];
      setItems(list);
      onFeeTypesChange?.(list);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setLoading(false);
    }
  }, [onFeeTypesChange]); // eslint-disable-line

  useEffect(() => {
    loadFeeTypes();
  }, [loadFeeTypes]);

  const openCreate = () => {
    setForm(emptyForm);
    setAmountError('');
    setModal({ mode: 'create' });
  };

  const openEdit = (f) => {
    setForm({
      code: f.code,
      name: f.name,
      description: f.description || '',
      defaultAmount: String(Number(f.defaultAmount) || ''),
      isRecurring: f.isRecurring,
      isActive: f.isActive,
    });
    setAmountError('');
    setModal({ mode: 'edit', data: f });
  };

  const save = async (e) => {
    e?.preventDefault();
    if (!form.code.trim() || !form.name.trim()) {
      toast.error('Kode dan nama jenis tagihan wajib diisi');
      return;
    }
    // Validasi akhir nominal (double-check) sebelum mengirim ke API.
    const { valid, error } = validateFeeAmount(form.defaultAmount);
    if (!valid) {
      setAmountError(error);
      toast.error(error);
      return;
    }
    setSaving(true);
    try {
      const payload = {
        code: form.code.trim().toUpperCase(),
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        defaultAmount: form.defaultAmount === '' ? 0 : Number(form.defaultAmount),
        isRecurring: form.isRecurring,
        isActive: form.isActive,
      };
      if (modal.mode === 'create') {
        await api.post('/masterdata/fee-types', payload);
        toast.success('Jenis tagihan berhasil ditambahkan');
      } else {
        await api.patch(`/masterdata/fee-types/${modal.data.id}`, payload);
        toast.success('Jenis tagihan berhasil diperbarui');
      }
      setModal(null);
      loadFeeTypes();
    } catch (err) {
      toast.error(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const del = async () => {
    if (!confirm?.id || saving) return;
    setSaving(true);
    try {
      await deleteOnce(`fee-type:${confirm.id}`, async () => {
        await api.delete(`/masterdata/fee-types/${confirm.id}`);
      });
      toast.success('Jenis tagihan dihapus permanen');
      setConfirm(null);
      loadFeeTypes();
    } catch (e) {
      toast.error(apiError(e, 'Jenis tagihan tidak dapat dihapus karena masih dipakai. Nonaktifkan saja.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-xl border border-slate-100 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
      <div className="flex flex-col gap-3 border-b border-slate-100 px-4 py-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700">
        <div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Pengaturan Jenis Tagihan</h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
            Kelola daftar jenis tagihan yang ditampilkan pada form Buat Tagihan Baru dan filter daftar tagihan.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-pospay px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-pospay-700"
        >
          <Icon.Plus width={18} height={18} />
          Tambah Jenis Tagihan
        </button>
      </div>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Spinner size={28} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="Belum ada jenis tagihan"
          description="Tambahkan jenis tagihan (contoh: SPP, Uang Gedung) untuk digunakan saat membuat tagihan siswa. Data tersimpan ke PostgreSQL."
          icon={Icon.Bills}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/80 text-left text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                <th className="px-4 py-3 font-medium">No</th>
                <th className="px-4 py-3 font-medium">Kode</th>
                <th className="px-4 py-3 font-medium">Nama Jenis Tagihan</th>
                <th className="px-4 py-3 font-medium">Deskripsi</th>
                <th className="px-4 py-3 font-medium text-right">Nominal Default</th>
                <th className="px-4 py-3 font-medium text-center">Berulang</th>
                <th className="px-4 py-3 font-medium text-center">Status</th>
                <th className="px-4 py-3 font-medium text-center">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {items.map((f, idx) => (
                <tr
                  key={f.id}
                  className="border-b border-slate-50 text-slate-700 hover:bg-slate-50/50 dark:border-slate-800 dark:text-slate-200 dark:hover:bg-slate-800/40"
                >
                  <td className="px-4 py-3 text-slate-500">{idx + 1}</td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{f.code}</td>
                  <td className="px-4 py-3">
                    <FeeTypeBadge feeType={f} />
                  </td>
                  <td className="max-w-[200px] truncate px-4 py-3 text-slate-500 dark:text-slate-400">
                    {f.description || '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-medium">{formatIDR(f.defaultAmount)}</td>
                  <td className="px-4 py-3 text-center">
                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      f.isRecurring
                        ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:ring-blue-800'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                    }`}
                    >
                      {f.isRecurring ? 'Ya' : 'Tidak'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      f.isActive
                        ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-800'
                        : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                    }`}
                    >
                      {f.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEdit(f)}
                        className="inline-flex items-center gap-1 rounded-lg border border-blue-200 px-2.5 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-400 dark:hover:bg-blue-950/40"
                      >
                        <Icon.Edit width={14} height={14} />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirm(f)}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        <Icon.Trash width={14} height={14} />
                        Hapus
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={!!modal}
        onClose={() => setModal(null)}
        title={modal?.mode === 'create' ? 'Tambah Jenis Tagihan' : 'Edit Jenis Tagihan'}
        footer={
          <>
            <button type="button" className="btn-secondary" onClick={() => setModal(null)}>
              Batal
            </button>
            <button type="button" className="btn-primary" onClick={save} disabled={saving || !!amountError}>
              {saving ? <Spinner size={16} className="text-white" /> : 'Simpan'}
            </button>
          </>
        }
      >
        <form onSubmit={save} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Kode" required>
              <input
                className="input font-mono uppercase"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                placeholder="SPP"
                required
                disabled={modal?.mode === 'edit'}
              />
            </Field>
            <Field label="Nama Jenis Tagihan" required>
              <input
                className="input"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="SPP Bulanan"
                required
              />
            </Field>
          </div>
          <Field label="Deskripsi">
            <textarea
              className="input"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Keterangan jenis tagihan (opsional)"
            />
          </Field>
          <Field label="Nominal Default (Rp)" error={amountError}>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-400">
                Rp
              </span>
              <input
                type="text"
                inputMode="numeric"
                min="1"
                max="200000"
                maxLength={10}
                className={`input pl-9 ${amountError ? 'border-red-400 focus:border-red-500 focus:ring-red-100' : ''}`}
                value={formatFeeAmountInput(form.defaultAmount)}
                onChange={(e) => handleAmountChange(e.target.value)}
                placeholder="1 - 200.000"
                aria-invalid={!!amountError}
              />
            </div>
            <p className="mt-1 text-xs text-slate-400">Maksimal nominal default adalah Rp200.000 (bilangan bulat). Kosongkan jika belum ditentukan.</p>
          </Field>
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={form.isRecurring}
                onChange={(e) => setForm({ ...form, isRecurring: e.target.checked })}
                className="rounded border-slate-300"
              />
              Tagihan berulang (bulanan)
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                className="rounded border-slate-300"
              />
              Aktif
            </label>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!confirm}
        message={`Hapus jenis tagihan "${confirm?.name}"? Jika masih dipakai oleh tagihan, gunakan opsi nonaktifkan melalui Edit.`}
        onConfirm={del}
        onClose={() => setConfirm(null)}
        loading={saving}
      />
    </section>
  );
}
