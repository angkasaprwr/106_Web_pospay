const { z } = require('zod');

// ============================================================
//  Batas nominal tagihan (mencegah human error, mis. salah ketik nol)
//  - Minimal Rp1
//  - Maksimal Rp200.000
//  Berlaku untuk Create, Bulk, dan Update tagihan.
// ============================================================
const MAX_BILL_AMOUNT = 200000;
const MIN_BILL_AMOUNT = 1;

const amountError = 'Nominal tagihan tidak boleh melebihi Rp200.000 dan minimal Rp1 (bilangan bulat).';

const amountField = z.coerce
  .number()
  .int('Nominal harus bilangan bulat')
  .min(MIN_BILL_AMOUNT, 'Nominal minimal Rp1')
  .max(MAX_BILL_AMOUNT, amountError);

const createBillSchema = z.object({
  studentId: z.string().min(1, 'Siswa wajib dipilih'),
  feeTypeId: z.string().min(1, 'Jenis tagihan wajib dipilih'),
  academicYearId: z.string().optional().or(z.literal('')),
  period: z.string().optional(),
  description: z.string().optional(),
  amount: amountField,
  discount: z.coerce.number().int().nonnegative().optional().default(0),
  dueDate: z.coerce.date().optional(),
});

const bulkBillSchema = z.object({
  feeTypeId: z.string().min(1),
  academicYearId: z.string().optional().or(z.literal('')),
  classId: z.string().optional().or(z.literal('')),
  period: z.string().optional(),
  description: z.string().optional(),
  amount: amountField,
  dueDate: z.coerce.date().optional(),
  target: z.enum(['ALL', 'CLASS']).default('ALL'),
});

const updateBillSchema = z.object({
  description: z.string().optional(),
  amount: amountField.optional(),
  discount: z.coerce.number().int().nonnegative().optional(),
  dueDate: z.coerce.date().optional(),
  period: z.string().optional(),
});

const listBillSchema = z.object({
  search: z.string().optional(),
  studentId: z.string().optional(),
  feeTypeId: z.string().optional(),
  classId: z.string().optional(),
  academicYearId: z.string().optional(),
  status: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE', 'WAIVED']).optional(),
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(1000).optional().default(10),
});

module.exports = { createBillSchema, bulkBillSchema, updateBillSchema, listBillSchema };
