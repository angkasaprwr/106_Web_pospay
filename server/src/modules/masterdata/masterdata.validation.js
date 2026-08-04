const { z } = require('zod');

const MAX_FEE_DEFAULT_AMOUNT = 200000;
const MIN_FEE_DEFAULT_AMOUNT = 1;

// Error object shared by Create & Update schemas agar pesan konsisten.
const FEE_AMOUNT_ERROR = {
  path: ['defaultAmount'],
  message: 'Nominal jenis tagihan tidak boleh melebihi Rp200.000 dan minimal Rp1 (bilangan bulat).',
};

// Nominal default dianggap valid bila: 0 (belum ditentukan) atau bilangan bulat 1..200000.
function isValidFeeDefaultAmount(value) {
  const amount = Number(value == null ? 0 : value);
  if (amount === 0) return true;
  if (!Number.isInteger(amount)) return false;
  return amount >= MIN_FEE_DEFAULT_AMOUNT && amount <= MAX_FEE_DEFAULT_AMOUNT;
}

const feeTypeBaseSchema = z.object({
  code: z.string().min(1, 'Kode wajib diisi'),
  name: z.string().min(1, 'Nama wajib diisi'),
  description: z.string().optional(),
  defaultAmount: z.coerce.number().optional().default(0),
  isRecurring: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

// Skema Create (POST). Refine dipanggil dalam satu baris agar tidak ambigu.
const feeTypeSchema = feeTypeBaseSchema.refine(
  (data) => isValidFeeDefaultAmount(data.defaultAmount),
  FEE_AMOUNT_ERROR
);

// Skema Update (PATCH) - semua field opsional, nominal tetap divalidasi bila dikirim.
const feeTypeUpdateSchema = feeTypeBaseSchema.partial().refine(
  (data) => (data.defaultAmount === undefined ? true : isValidFeeDefaultAmount(data.defaultAmount)),
  FEE_AMOUNT_ERROR
);

const paymentMethodSchema = z.object({
  name: z.string().min(1, 'Nama wajib diisi'),
  channel: z.enum(['CASH', 'TRANSFER', 'QRIS', 'VIRTUAL_ACCOUNT', 'OTHER']).optional().default('TRANSFER'),
  accountName: z.string().optional(),
  accountNo: z.string().optional(),
  instruction: z.string().optional(),
  isActive: z.boolean().optional().default(true),
  paymentType: z.enum(['CASH', 'QRIS_MIDTRANS', 'TRANSFER', 'TRANSFER_MIDTRANS', 'OTHER']).optional(),
  gateway: z.enum(['midtrans', 'manual']).optional(),
  merchantName: z.string().optional(),
  merchantId: z.string().optional(),
  midtransClientKey: z.string().optional(),
  midtransServerKey: z.string().optional(),
  productionMode: z.boolean().optional().default(false),
  callbackUrl: z.union([z.string().url(), z.literal('')]).optional(),
});

const academicYearSchema = z.object({
  name: z.string().min(1, 'Nama tahun ajaran wajib diisi'),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  isActive: z.boolean().optional().default(false),
});

const classSchema = z.object({
  name: z.string().min(1, 'Nama kelas wajib diisi'),
  grade: z.coerce.number().int().min(1).max(12),
  homeroom: z.string().optional(),
  academicYearId: z.string().min(1, 'Tahun ajaran wajib dipilih'),
});

module.exports = {
  feeTypeSchema,
  feeTypeUpdateSchema,
  paymentMethodSchema,
  academicYearSchema,
  classSchema,
};

