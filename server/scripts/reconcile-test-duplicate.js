require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { computeStatus } = require('../src/modules/bills/bill.helper');

const prisma = new PrismaClient();

(async () => {
  const target = await prisma.payment.findFirst({
    where: { transactionId: 'txn-test-001' },
    include: { invoice: true },
  });
  if (!target) {
    console.log('No txn-test-001 found');
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { id: target.id },
      data: {
        status: 'REJECTED',
        rejectionReason: 'Data replay pengujian duplikat',
        midtransStatus: 'test_duplicate',
      },
    });
    await tx.paymentHistory.create({
      data: {
        paymentId: target.id,
        status: 'REJECTED',
        amount: target.amount,
        note: 'Data replay pengujian duplikat dibersihkan',
        metadata: { cleanup: true },
      },
    });
    if (target.invoice) {
      await tx.invoice.update({
        where: { id: target.invoice.id },
        data: { status: 'ISSUED', paidAt: null },
      });
    }
    const verified = await tx.payment.findMany({
      where: { billId: target.billId, status: 'VERIFIED' },
      select: { amount: true },
    });
    const bill = await tx.bill.findUnique({ where: { id: target.billId } });
    const paidAmount = verified.reduce((sum, item) => sum + Number(item.amount), 0);
    const status = computeStatus({ ...bill, paidAmount });
    await tx.bill.update({ where: { id: target.billId }, data: { paidAmount, status } });
    console.log(JSON.stringify({ paymentId: target.id, billId: target.billId, paidAmount, status }, null, 2));
  });
})()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
