const { prisma } = require('../../config/prisma');
const { ApiError } = require('../../core/ApiError');
const { toNumber } = require('../../utils/money');
const { outstanding } = require('../bills/bill.helper');

async function resolveStudent(user) {
  const include = { schoolClass: { include: { academicYear: true } } };

  if (user.studentId) {
    const student = await prisma.student.findUnique({
      where: { id: user.studentId },
      include,
    });
    if (student) return student;
  }

  // Fallback: akun siswa belum terhubung lewat relasi — cari berdasarkan userId atau NIS (username).
  let student = await prisma.student.findFirst({
    where: {
      OR: [
        { userId: user.id },
        { nis: user.username },
      ],
    },
    include,
  });

  if (!student) {
    throw ApiError.forbidden('Akun ini belum terhubung ke data siswa. Hubungi bendahara sekolah.');
  }

  if (!student.userId) {
    student = await prisma.student.update({
      where: { id: student.id },
      data: { userId: user.id },
      include,
    });
  }

  return student;
}

async function dashboard(user) {
  const student = await resolveStudent(user);
  const bills = await prisma.bill.findMany({
    where: { studentId: student.id },
    include: { feeType: true },
    orderBy: { dueDate: 'asc' },
  });

  let totalBilled = 0;
  let totalPaid = 0;
  let totalOutstanding = 0;
  let overdueCount = 0;
  bills.forEach((b) => {
    const payable = Math.max(0, toNumber(b.amount) - toNumber(b.discount));
    totalBilled += payable;
    totalPaid += toNumber(b.paidAmount);
    totalOutstanding += outstanding(b);
    if (b.status === 'OVERDUE') overdueCount += 1;
  });

  const upcoming = bills
    .filter((b) => ['UNPAID', 'PARTIAL', 'OVERDUE'].includes(b.status))
    .slice(0, 5);

  return {
    student: {
      id: student.id,
      nis: student.nis,
      fullName: student.fullName,
      className: student.schoolClass?.name || null,
      academicYear: student.schoolClass?.academicYear?.name || null,
    },
    summary: { totalBilled, totalPaid, totalOutstanding, overdueCount, billCount: bills.length },
    upcoming,
  };
}

async function dispensationForm(user) {
  const student = await resolveStudent(user);
  const bills = await prisma.bill.findMany({
    where: {
      studentId: student.id,
      status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE'] },
    },
    include: { feeType: true },
    orderBy: { dueDate: 'asc' },
  });

  return {
    student: {
      fullName: student.fullName,
      nis: student.nis,
      className: student.schoolClass?.name || null,
    },
    bills: bills.map((bill) => ({
      id: bill.id,
      title: bill.description || bill.feeType?.name || 'Tagihan',
      feeType: bill.feeType ? { name: bill.feeType.name } : null,
      remainingAmount: outstanding(bill),
      dueDate: bill.dueDate,
    })),
    submittedAt: new Date().toISOString(),
  };
}

async function listBills(user, query) {
  const student = await resolveStudent(user);
  const where = { studentId: student.id };
  if (query.status) where.status = query.status;
  const page = Math.max(1, parseInt(query.page || '1', 10));
  const limit = Math.min(100, parseInt(query.limit || '20', 10));
  const [items, total] = await Promise.all([
    prisma.bill.findMany({
      where,
      include: { feeType: true, payments: { where: { status: { in: ['PENDING', 'VERIFIED'] } }, orderBy: { createdAt: 'desc' } } },
      orderBy: { dueDate: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.bill.count({ where }),
  ]);
  return { items, total, page, limit };
}

async function billDetail(user, id) {
  const student = await resolveStudent(user);
  const bill = await prisma.bill.findUnique({
    where: { id },
    include: { feeType: true, payments: { orderBy: { createdAt: 'desc' }, include: { paymentMethod: true } }, dispensations: true },
  });
  if (!bill || bill.studentId !== student.id) throw ApiError.notFound('Tagihan tidak ditemukan');
  const { sanitizeMethodForPortal } = require('../payment/payment.service');
  const payments = bill.payments.map((payment) => ({
    ...payment,
    paymentMethod: sanitizeMethodForPortal(payment.paymentMethod),
  }));
  return { ...bill, payments };
}

async function listPayments(user, query) {
  const student = await resolveStudent(user);
  const page = Math.max(1, parseInt(query.page || '1', 10));
  const limit = Math.min(100, parseInt(query.limit || '20', 10));
  const where = { bill: { studentId: student.id } };
  if (query.status) where.status = query.status;
  if (query.year) {
    const y = parseInt(query.year, 10);
    if (!Number.isNaN(y)) {
      where.createdAt = {
        gte: new Date(`${y}-01-01T00:00:00.000Z`),
        lt: new Date(`${y + 1}-01-01T00:00:00.000Z`),
      };
    }
  }
  const [items, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: { bill: { include: { feeType: true } }, paymentMethod: true },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.payment.count({ where }),
  ]);
  const { sanitizeMethodForPortal } = require('../payment/payment.service');
  return {
    items: items.map((payment) => ({
      ...payment,
      paymentMethod: sanitizeMethodForPortal(payment.paymentMethod),
    })),
    total,
    page,
    limit,
  };
}

async function listDispensations(user, query) {
  const student = await resolveStudent(user);
  const page = Math.max(1, parseInt(query.page || '1', 10));
  const limit = Math.min(100, parseInt(query.limit || '20', 10));
  const where = { studentId: student.id };
  if (query.status) where.status = query.status;
  const [items, total] = await Promise.all([
    prisma.dispensation.findMany({
      where,
      include: { bill: { include: { feeType: true } }, reviewedBy: { select: { fullName: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.dispensation.count({ where }),
  ]);
  return { items, total, page, limit };
}

async function paymentMethods() {
  const { sanitizeMethodForPortal } = require('../payment/payment.service');
  const methods = await prisma.paymentMethod.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  return methods.map(sanitizeMethodForPortal);
}

/** Versi ringan untuk deteksi perubahan tagihan / metode pembayaran tanpa memuat seluruh data. */
async function catalogSyncVersion(user) {
  const student = await resolveStudent(user);
  const [billAgg, methodAgg, paymentAgg] = await Promise.all([
    prisma.bill.aggregate({
      where: { studentId: student.id },
      _max: { updatedAt: true },
      _count: { id: true },
    }),
    prisma.paymentMethod.aggregate({
      where: { isActive: true },
      _max: { updatedAt: true },
      _count: { id: true },
    }),
    prisma.payment.aggregate({
      where: { bill: { studentId: student.id } },
      _max: { updatedAt: true },
      _count: { id: true },
    }),
  ]);
  const billsUpdated = billAgg._max.updatedAt?.toISOString() || '';
  const methodsUpdated = methodAgg._max.updatedAt?.toISOString() || '';
  const paymentsUpdated = paymentAgg._max.updatedAt?.toISOString() || '';
  return {
    billsVersion: `${billAgg._count.id}:${billsUpdated}`,
    methodsVersion: `${methodAgg._count.id}:${methodsUpdated}`,
    paymentsVersion: `${paymentAgg._count.id}:${paymentsUpdated}`,
  };
}

module.exports = {
  resolveStudent,
  dashboard,
  dispensationForm,
  listBills,
  billDetail,
  listPayments,
  listDispensations,
  paymentMethods,
  catalogSyncVersion,
};
