const { prisma } = require('../../config/prisma');
const { toNumber, formatIDR } = require('../../utils/money');
const { outstanding } = require('../bills/bill.helper');

function dateRange(query) {
  const where = {};
  if (query.from || query.to) {
    where.gte = query.from ? new Date(query.from) : undefined;
    where.lte = query.to ? new Date(`${query.to}T23:59:59`) : undefined;
  }
  return Object.keys(where).length ? where : undefined;
}

function yearRange(year) {
  const y = parseInt(year, 10) || new Date().getFullYear();
  return { gte: new Date(`${y}-01-01T00:00:00`), lte: new Date(`${y}-12-31T23:59:59`) };
}

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function paymentPeriodRange(query) {
  const now = new Date();
  const year = parseInt(query.year, 10) || now.getFullYear();
  const period = query.period || query.periodType || 'year';

  if (period === 'month') {
    const month = Math.min(Math.max(parseInt(query.month, 10) || (now.getMonth() + 1), 1), 12);
    return { year, month, gte: new Date(year, month - 1, 1), lte: new Date(year, month, 0, 23, 59, 59) };
  }

  if (period === 'quarter') {
    const quarter = Math.min(Math.max(parseInt(query.quarter, 10) || 1, 1), 4);
    const startMonth = (quarter - 1) * 3;
    return { year, quarter, gte: new Date(year, startMonth, 1), lte: new Date(year, startMonth + 3, 0, 23, 59, 59) };
  }

  return { year, gte: new Date(`${year}-01-01T00:00:00`), lte: new Date(`${year}-12-31T23:59:59`) };
}

function paymentWhere(query) {
  const range = paymentPeriodRange(query);
  const where = {
    status: 'VERIFIED',
    paidAt: { gte: range.gte, lte: range.lte },
  };
  if (query.feeTypeId) where.bill = { feeTypeId: query.feeTypeId };
  if (query.classId) where.bill = { ...(where.bill || {}), student: { classId: query.classId } };
  return { where, range };
}

async function paymentReportDashboard(query) {
  const { where, range } = paymentWhere(query);
  const feeTypeId = query.feeTypeId || null;
  const prevRange = yearRange(range.year - 1);

  const [payments, prevVerified] = await Promise.all([
    prisma.payment.findMany({
      where,
      orderBy: { paidAt: 'desc' },
      include: {
        paymentMethod: true,
        bill: { include: { feeType: true, student: { include: { schoolClass: true } } } },
      },
    }),
    prisma.payment.findMany({
      where: { status: 'VERIFIED', paidAt: prevRange, ...(feeTypeId ? { bill: { feeTypeId } } : {}) },
    }),
  ]);

  const totalIncome = payments.reduce((s, p) => s + toNumber(p.amount), 0);
  const prevIncome = prevVerified.reduce((s, p) => s + toNumber(p.amount), 0);
  const growthPct = prevIncome > 0 ? Number((((totalIncome - prevIncome) / prevIncome) * 100).toFixed(1)) : 0;
  const paidStudentIds = new Set(payments.map((p) => p.bill.studentId));

  const chart = MONTHS_ID.map((name, m) => {
    const income = payments
      .filter((p) => new Date(p.paidAt).getMonth() === m)
      .reduce((s, p) => s + toNumber(p.amount), 0);
    return {
      month: name.slice(0, 3),
      label: name,
      value: income,
      valueJt: income ? `${(income / 1_000).toFixed(0)} rb` : '0',
    };
  });

  const rows = payments.map((p) => {
    const paidAt = new Date(p.paidAt);
    return {
      id: p.id,
      reference: p.reference,
      paidAt: p.paidAt,
      paidAtFormatted: paidAt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }),
      paidTimeFormatted: paidAt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false }).replace('.', ':'),
      period: `${MONTHS_ID[paidAt.getMonth()]} ${paidAt.getFullYear()}`,
      tagihan: p.bill.feeType.name,
      student: p.bill.student.fullName,
      className: p.bill.student.schoolClass?.name || '-',
      totalDibayar: 1,
      method: p.paymentMethod?.name || p.channel,
      totalIncome: toNumber(p.amount),
      totalIncomeFormatted: formatIDR(p.amount),
      status: 'Lunas',
    };
  });

  return {
    stats: {
      totalIncome,
      totalIncomeFormatted: formatIDR(totalIncome),
      totalTransactions: payments.length,
      studentsPaid: paidStudentIds.size,
      pendingCount: 0,
      rejectedCount: 0,
      year: range.year,
      growthPct,
    },
    rows,
    totalRow: null,
    chart,
  };
}

async function paymentReport(query) {
  const { where } = paymentWhere(query);

  const payments = await prisma.payment.findMany({
    where,
    orderBy: { paidAt: 'desc' },
    include: {
      paymentMethod: true,
      bill: { include: { feeType: true, student: { include: { schoolClass: true } } } },
    },
  });

  const total = payments.reduce((s, p) => s + toNumber(p.amount), 0);
  return { payments, total };
}

async function arrearsReport(query) {
  // Treat DISPENSATION as a form of arrears (tunggakan) per business rules
  const where = { status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE', 'DISPENSATION'] } };
  if (query.classId) where.student = { classId: query.classId };
  if (query.feeTypeId) where.feeTypeId = query.feeTypeId;
  const dateFilter = resolveReportDateFilter(query);
  if (dateFilter) where.dueDate = dateFilter;

  const bills = await prisma.bill.findMany({
    where,
    orderBy: { dueDate: 'asc' },
    include: { feeType: true, student: { include: { schoolClass: true } } },
  });

  const rows = bills.map((b) => ({ ...b, outstanding: outstanding(b) }));
  const total = rows.reduce((s, b) => s + b.outstanding, 0);
  return { bills: rows, total };
}

function resolveReportDateFilter(query) {
  const now = new Date();
  const year = parseInt(query.year, 10) || now.getFullYear();
  const period = query.period || query.periodType;
  const month = query.month ? Math.min(Math.max(parseInt(query.month, 10), 1), 12) : null;

  if (period === 'month' && month) {
    return { gte: new Date(year, month - 1, 1), lte: new Date(year, month, 0, 23, 59, 59) };
  }
  if (period === 'quarter') {
    const quarter = Math.min(Math.max(parseInt(query.quarter, 10) || 1, 1), 4);
    const startMonth = (quarter - 1) * 3;
    return { gte: new Date(year, startMonth, 1), lte: new Date(year, startMonth + 3, 0, 23, 59, 59) };
  }
  if (period === 'year' || query.year) {
    return yearRange(String(year));
  }
  return null;
}

async function arrearsReportDashboard(query) {
  const { bills } = await arrearsReport(query);
  const studentMap = new Map();

  bills.forEach((b) => {
    const sid = b.studentId;
    const out = outstanding(b);
    const paid = toNumber(b.paidAmount);
    const totalBill = toNumber(b.amount) - toNumber(b.discount);
    if (!studentMap.has(sid)) {
      studentMap.set(sid, {
        studentId: sid,
        nis: b.student.nis,
        fullName: b.student.fullName,
        className: b.student.schoolClass?.name || '-',
        totalTagihan: 0,
        totalTerbayar: 0,
        sisaTunggakan: 0,
        jumlahTagihan: 0,
        lastDueDate: null,
        bills: [],
      });
    }
    const row = studentMap.get(sid);
    row.totalTagihan += totalBill;
    row.totalTerbayar += paid;
    row.sisaTunggakan += out;
    row.jumlahTagihan += 1;
    row.bills.push(b);
    if (b.dueDate && (!row.lastDueDate || new Date(b.dueDate) > new Date(row.lastDueDate))) {
      row.lastDueDate = b.dueDate;
    }
  });

  const rows = Array.from(studentMap.values())
    .sort((a, b) => b.sisaTunggakan - a.sisaTunggakan)
    .map((r) => ({
      studentId: r.studentId,
      nis: r.nis,
      fullName: r.fullName,
      className: r.className,
      totalTagihan: r.totalTagihan,
      totalTerbayar: r.totalTerbayar,
      sisaTunggakan: r.sisaTunggakan,
      jumlahTagihan: r.jumlahTagihan,
      totalTagihanFormatted: formatIDR(r.totalTagihan),
      totalTerbayarFormatted: formatIDR(r.totalTerbayar),
      sisaTunggakanFormatted: formatIDR(r.sisaTunggakan),
      tunggakanTerakhir: r.lastDueDate
        ? new Date(r.lastDueDate).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
        : '-',
    }));

  const totalNominal = rows.reduce((s, r) => s + r.sisaTunggakan, 0);
  return {
    stats: {
      totalStudents: rows.length,
      totalBills: bills.length,
      totalNominal,
      totalNominalFormatted: formatIDR(totalNominal),
      avgPerStudent: rows.length ? totalNominal / rows.length : 0,
      avgPerStudentFormatted: formatIDR(rows.length ? totalNominal / rows.length : 0),
    },
    rows,
  };
}

async function dispensationReport(query) {
  const where = {
    status: 'APPROVED',
    reviewedAt: { not: null },
  };
  if (query.type) where.type = query.type;
  const dateFilter = resolveReportDateFilter(query);
  if (dateFilter) where.reviewedAt = { ...where.reviewedAt, ...dateFilter };

  const items = await prisma.dispensation.findMany({
    where,
    orderBy: { reviewedAt: 'desc' },
    include: { student: { include: { schoolClass: true } }, bill: { include: { feeType: true } }, reviewedBy: { select: { fullName: true } } },
  });
  const total = items.reduce((s, d) => s + toNumber(d.amount), 0);
  return { items, total };
}

async function dispensationReportDashboard(query) {
  const { items, total } = await dispensationReport(query);
  const studentIds = new Set(items.map((d) => d.studentId));
  const totalArrears = items.reduce((s, d) => s + (d.bill ? outstanding(d.bill) : 0), 0);

  const rows = items.map((d) => ({
    id: d.id,
    nis: d.student.nis,
    fullName: d.student.fullName,
    className: d.student.schoolClass?.name || '-',
    type: d.type,
    reason: d.reason,
    status: d.status,
    tanggal: d.reviewedAt
      ? new Date(d.reviewedAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
      : '-',
    submittedAt: new Date(d.createdAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }),
    reviewedAt: d.reviewedAt
      ? new Date(d.reviewedAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })
      : '-',
    reviewer: d.reviewedBy?.fullName || '-',
  }));

  return {
    stats: {
      total: items.length,
      approved: items.length,
      pending: 0,
      rejected: 0,
      totalNominal: total,
      totalNominalFormatted: formatIDR(total),
      totalArrears,
      totalArrearsFormatted: formatIDR(totalArrears),
      studentCount: studentIds.size,
    },
    chart: MONTHS_ID.map((name, m) => ({
      month: name.slice(0, 3),
      label: name,
      value: items.filter((d) => d.reviewedAt && new Date(d.reviewedAt).getMonth() === m).length,
    })),
    rows,
  };
}

// ---- Mappers to flat rows for export ----
function paymentRows(payments) {
  return payments.map((p) => ({
    reference: p.reference,
    date: p.paidAt ? new Date(p.paidAt).toLocaleDateString('id-ID') : '-',
    nis: p.bill.student.nis,
    student: p.bill.student.fullName,
    className: p.bill.student.schoolClass?.name || '-',
    feeType: p.bill.feeType.name,
    method: p.paymentMethod?.name || p.channel,
    amount: toNumber(p.amount),
    amountFormatted: formatIDR(p.amount),
  }));
}

function arrearsRows(bills) {
  return bills.map((b) => ({
    invoiceNo: b.invoiceNo,
    nis: b.student.nis,
    student: b.student.fullName,
    className: b.student.schoolClass?.name || '-',
    feeType: b.feeType.name,
    dueDate: b.dueDate ? new Date(b.dueDate).toLocaleDateString('id-ID') : '-',
    status: b.status,
    outstanding: b.outstanding,
    outstandingFormatted: formatIDR(b.outstanding),
  }));
}

function dispensationRows(items) {
  return items.map((d) => ({
    date: d.reviewedAt ? new Date(d.reviewedAt).toLocaleDateString('id-ID') : '-',
    nis: d.student.nis,
    student: d.student.fullName,
    className: d.student.schoolClass?.name || '-',
    type: d.type,
    reason: d.reason,
    amount: toNumber(d.amount),
    amountFormatted: formatIDR(d.amount),
    status: d.status,
    reviewer: d.reviewedBy?.fullName || '-',
  }));
}

module.exports = {
  paymentReport,
  paymentReportDashboard,
  arrearsReport,
  arrearsReportDashboard,
  dispensationReport,
  dispensationReportDashboard,
  paymentRows,
  arrearsRows,
  dispensationRows,
};
