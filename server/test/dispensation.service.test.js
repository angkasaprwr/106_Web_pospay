jest.mock('../src/config/prisma', () => ({
  prisma: {
    dispensation: { findUnique: jest.fn() },
    bill: { update: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock('../src/modules/audit/audit.service', () => ({ recordAudit: jest.fn() }));
jest.mock('../src/modules/notifications/notification.service', () => ({ notifyUser: jest.fn() }));
jest.mock('../src/services/socket.service', () => ({ emitCatalogChanged: jest.fn(), emitNotificationChanged: jest.fn() }));

const { prisma } = require('../src/config/prisma');
const { ApiError } = require('../src/core/ApiError');
const dispService = require('../src/modules/dispensations/dispensation.service');

describe('Dispensation review flow', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  test('throws 404 when dispensation not found', async () => {
    prisma.dispensation.findUnique.mockResolvedValue(null);

    await expect(dispService.review('missing-id', { status: 'APPROVED' }, { id: 'actor' }, {})).rejects.toMatchObject({ statusCode: 404 });
  });

  test('throws 400 when already processed (updateMany returns count 0)', async () => {
    const disp = { id: 'd1', bill: null, student: {} };
    prisma.dispensation.findUnique.mockResolvedValue(disp);

    prisma.$transaction.mockImplementation(async (cb) => cb({
      dispensation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      bill: { update: jest.fn() },
    }));

    await expect(dispService.review('d1', { status: 'APPROVED' }, { id: 'actor' }, {})).rejects.toMatchObject({ statusCode: 400 });
  });

  test('updates bill status to DISPENSATION when approved', async () => {
    const disp = {
      id: 'd2',
      bill: { id: 'b1', amount: 1000, discount: 0, paidAmount: 0, dueDate: null },
      student: { userId: 'u1' },
      type: 'DISCOUNT',
      amount: 100,
    };

    prisma.dispensation.findUnique.mockResolvedValue(disp);

    const txBillUpdate = jest.fn().mockResolvedValue({});
    prisma.$TransactionMock = { dispensation: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) }, bill: { update: txBillUpdate } };
    prisma.$transaction.mockImplementation(async (cb) => cb(prisma.$TransactionMock));

    // call review
    const result = await dispService.review('d2', { status: 'APPROVED', amount: 100 }, { id: 'actor' }, {});

    // verify bill.update was called with DISPENSATION status
    expect(txBillUpdate).toHaveBeenCalledWith({ where: { id: 'b1' }, data: expect.objectContaining({ status: 'DISPENSATION' }) });
    // verify returned object is the repository detail (mocked by findUnique previously)
    expect(result).toBeDefined();
  });

  test('concurrent reviews: only one succeeds (idempotency)', async () => {
    // Prepare dispensation
    const disp = {
      id: 'dc1',
      bill: { id: 'bb1', amount: 1000, discount: 0, paidAmount: 0, dueDate: null },
      student: { userId: 'uu1' },
      type: 'DISCOUNT',
      amount: 100,
    };
    prisma.dispensation.findUnique.mockResolvedValue(disp);

    // Make $transaction simulate two concurrent callers: first call updateMany -> count:1, second -> count:0
    let callCount = 0;
    const txMock = {
      dispensation: { updateMany: jest.fn().mockImplementation(async () => {
        callCount += 1;
        return { count: callCount === 1 ? 1 : 0 };
      }) },
      bill: { update: jest.fn().mockResolvedValue({}) },
    };

    prisma.$transaction.mockImplementation(async (cb) => cb(txMock));

    const p1 = dispService.review('dc1', { status: 'APPROVED', amount: 100 }, { id: 'actor1' }, {});
    const p2 = dispService.review('dc1', { status: 'APPROVED', amount: 100 }, { id: 'actor2' }, {});

    const results = await Promise.allSettled([p1, p2]);

    // One should be fulfilled, the other rejected with ApiError badRequest
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(rejected[0].reason).toMatchObject({ statusCode: 400 });
  });
});
