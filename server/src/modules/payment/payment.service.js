const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const path = require('path');
const { prisma } = require('../../config/prisma');
const { ApiError } = require('../../core/ApiError');
const { env } = require('../../config/env');
const { outstanding, computeStatus } = require('../bills/bill.helper');
const { generatePaymentRef, generateMidtransOrderId } = require('../../utils/identifiers');
const { toNumber } = require('../../utils/money');
const { recordAudit } = require('../audit/audit.service');
const { notifyUser } = require('../notifications/notification.service');
const { resolveStudent } = require('../portal/portal.service');
const legacyPaymentService = require('../payments/payment.service');
const { paymentRepository } = require('./repository/payment.repository');
const midtransGateway = require('./gateway/midtrans.gateway');
const {
  FCM_SUCCESS_TITLE,
  FCM_SUCCESS_BODY,
  isMidtransQrisMethod,
  isMidtransTransferMethod,
  isCashPaymentMethod,
} = require('./domain/payment.domain');
const {
  sanitizeMethodForPortal,
  resolveQrDisplayUrl,
  formatPaymentStatusResponse,
  isEmvQrisString,
  isInvalidQrisSource,
} = require('./dto/payment.dto');
const { emitPaymentUpdated, emitCatalogChanged } = require('../../services/socket.service');
const { logger } = require('../../utils/logger');

function drawPospayLogo(doc, x, y, size = 40) {
  doc.save();
  doc.roundedRect(x, y, size, size, 8).fill('#0056D2');
  doc.fillColor('#ffffff').fontSize(size * 0.28).text('P', x + size * 0.34, y + size * 0.28);
  doc.restore();
  doc.fillColor('#000000');
}

async function validateBillForStudent(billId, actor) {
  const bill = await prisma.bill.findUnique({
    where: { id: billId },
    include: { student: true, feeType: true },
  });
  if (!bill) throw ApiError.notFound('Tagihan tidak ditemukan');

  const student = await resolveStudent(actor);
  if (bill.studentId !== student.id) {
    throw ApiError.forbidden('Anda hanya dapat membayar tagihan milik sendiri');
  }
  if (bill.status === 'PAID' || bill.status === 'WAIVED') {
    throw ApiError.badRequest('Tagihan ini sudah lunas atau dibebaskan');
  }

  const pending = await paymentRepository.findPendingByBillId(bill.id);
  if (pending) {
    throw ApiError.badRequest('Tagihan ini masih memiliki pembayaran yang menunggu proses');
  }

  return { bill, student };
}

async function loadPaymentMethod(paymentMethodId) {
  const method = await prisma.paymentMethod.findUnique({ where: { id: paymentMethodId } });
  if (!method || !method.isActive) throw ApiError.badRequest('Metode pembayaran tidak valid');
  return method;
}

async function notifyTreasurers(payload) {
  const treasurers = await prisma.user.findMany({
    where: { role: 'BENDAHARA', isActive: true },
    select: { id: true },
  });
  await Promise.all(treasurers.map((t) => notifyUser(t.id, payload)));
}

async function recordPaymentNotification(paymentId, userId, type, title, body) {
  await paymentRepository.createPaymentNotification({ paymentId, userId, type, title, body });
  if (userId) {
    await notifyUser(userId, { title, body, type, data: { paymentId } });
  }
}

async function createCashPayment(input, actor, req) {
  const method = await loadPaymentMethod(input.paymentMethodId);
  if (!isCashPaymentMethod(method)) {
    throw ApiError.badRequest('Metode pembayaran bukan tunai');
  }

  const { bill, student } = await validateBillForStudent(input.billId, actor);
  const amount = input.amount ?? outstanding(bill);
  if (amount > outstanding(bill) + 0.001) {
    throw ApiError.badRequest(`Nominal melebihi sisa tagihan (${outstanding(bill)})`);
  }

  // Satu pembayaran PENDING per tagihan — hindari duplikat setelah batal/bayar ulang.
  const existingPending = await paymentRepository.findPendingByBillId(bill.id);
  if (existingPending) {
    if (
      existingPending.paymentMethodId === method.id
      || existingPending.channel === 'CASH'
      || existingPending.paymentType === 'CASH'
    ) {
      return paymentRepository.findPaymentById(existingPending.id);
    }
    await prisma.payment.delete({ where: { id: existingPending.id } }).catch(() => {});
  }

  const payment = await paymentRepository.createPaymentWithHistory(
    {
      reference: generatePaymentRef(),
      billId: bill.id,
      paymentMethodId: method.id,
      amount,
      channel: 'CASH',
      paymentType: 'CASH',
      gateway: method.gateway || 'manual',
      note: input.note || null,
      status: 'PENDING',
    },
    'Pembayaran tunai diajukan — menunggu verifikasi bendahara',
  );

  await recordAudit({ userId: actor.id, action: 'CREATE', entity: 'Payment', entityId: payment.id, req });
  await notifyTreasurers({
    title: 'Pembayaran Tunai Menunggu Verifikasi',
    body: `${student.fullName} mengajukan pembayaran tunai ${bill.feeType.name}.`,
    type: 'PAYMENT_SUBMITTED',
    data: { paymentId: payment.id, billId: bill.id },
  });

  emitPaymentUpdated({ ...payment, bill: { student } }, { paymentType: 'CASH' });
  return payment;
}

async function createMidtransPayment(input, actor, req) {
  const method = await loadPaymentMethod(input.paymentMethodId);
  if (!isMidtransQrisMethod(method)) {
    throw ApiError.badRequest('Metode pembayaran bukan QRIS Midtrans');
  }

  const bill = await prisma.bill.findUnique({
    where: { id: input.billId },
    include: { student: true, feeType: true },
  });
  if (!bill) throw ApiError.notFound('Tagihan tidak ditemukan');

  const student = await resolveStudent(actor);
  if (bill.studentId !== student.id) {
    throw ApiError.forbidden('Anda hanya dapat membayar tagihan milik sendiri');
  }
  if (bill.status === 'PAID' || bill.status === 'WAIVED') {
    throw ApiError.badRequest('Tagihan ini sudah lunas atau dibebaskan');
  }

  const schoolAccount = {
    bank: 'BNI',
    accountNo: method.accountNo || '6513009817',
    accountName: method.accountName || 'PAPK SMP PUSPONEGORO BREBES',
  };

  const keys = midtransGateway.resolveKeys(method);

  // Sandbox wajib untuk QRIS scannable — key Production (Mid-server-) → "No payment channels"
  if (env.midtrans.isProduction === false) {
    midtransGateway.assertSandboxConfigured(method);
  }

  // Jika sudah ada transaksi QRIS Midtrans pending, kembalikan QR yang sama
  // kecuali pending lama adalah demo lokal / Snap tanpa kanal — regenerate jika key Midtrans sudah valid.
  const existingPending = await paymentRepository.findPendingByBillId(bill.id);
  if (existingPending) {
    const full = await paymentRepository.findPaymentByInvoiceRef(existingPending.id);
    if (
      full
      && isMidtransQrisMethod(full.paymentMethod || method)
      && (full.paymentMethodId === method.id || full.channel === 'QRIS')
    ) {
      const hasEmv = isEmvQrisString(full.qrString);
      const invalidSrc = isInvalidQrisSource(full.qrString);
      const expired = full.expiryTime ? new Date(full.expiryTime).getTime() <= Date.now() : false;
      const wasLocal = String(full.transactionId || '').startsWith('sandbox-local-') || invalidSrc;
      const canUpgrade = (wasLocal || expired || !hasEmv)
        && midtransGateway.hasValidMidtransKeys(keys)
        && midtransGateway.isSandboxKeyPair(keys);

      // Reuse hanya QR EMV Midtrans yang masih berlaku (< 24 jam)
      if (!canUpgrade && hasEmv && !expired) {
        const qrUrl = await resolveQrDisplayUrl(full.qrUrl, full.qrString, { serverKey: keys.serverKey, preferDataUrl: true });
        if (qrUrl) {
          const sandboxLocal = String(full.transactionId || '').startsWith('sandbox-local-');
          return {
            ...full,
            qr_string: full.qrString,
            qr_url: qrUrl,
            qrDataUrl: qrUrl,
            midtrans_qr_image_url: /^https?:\/\//i.test(String(full.qrUrl || '')) ? full.qrUrl : null,
            expiry_time: full.expiryTime,
            transaction_id: full.transactionId,
            order_id: full.orderId,
            gross_amount: toNumber(full.amount),
            school_name: env.school.name,
            invoice_no: bill.invoiceNo,
            school_account: schoolAccount,
            sandbox_local: sandboxLocal,
            scannable: !sandboxLocal,
            snap_token: full.snapToken || null,
            token: full.snapToken || null,
            snap_redirect_url: full.redirectUrl || null,
            redirect_url: full.redirectUrl || null,
            midtrans_client_key: keys.clientKey,
            midtrans_is_production: keys.isProduction,
            midtrans_channel_inactive: false,
            midtrans_hint: null,
            display_mode: sandboxLocal ? 'demo' : 'qris_image',
            transaction_status: full.midtransStatus || 'pending',
            payment_type: 'qris',
            created_at: full.createdAt,
            expired: false,
            midtrans_simulator_url: !keys.isProduction
              ? 'https://simulator.sandbox.midtrans.com/openapi/qris/index'
              : null,
          };
        }
        throw ApiError.badRequest('Tagihan ini masih memiliki pembayaran yang menunggu proses');
      }
      // Tolak pending demo / Snap/non-EMV → buat charge Midtrans QRIS EMV baru
      await prisma.payment.update({
        where: { id: full.id },
        data: { status: 'REJECTED', rejectionReason: 'Diganti QRIS Midtrans scannable' },
      });
    } else {
      throw ApiError.badRequest('Tagihan ini masih memiliki pembayaran yang menunggu proses');
    }
  }

  const amount = input.amount ?? outstanding(bill);
  if (amount > outstanding(bill) + 0.001) {
    throw ApiError.badRequest(`Nominal melebihi sisa tagihan (${outstanding(bill)})`);
  }

  const orderId = generateMidtransOrderId();
  const payment = await paymentRepository.createPaymentWithHistory(
    {
      reference: generatePaymentRef(),
      billId: bill.id,
      paymentMethodId: method.id,
      amount,
      channel: 'QRIS',
      paymentType: 'QRIS_MIDTRANS',
      gateway: 'midtrans',
      orderId,
      note: input.note || null,
      status: 'PENDING',
    },
    'Transaksi QRIS Midtrans dibuat',
  );

  let charge;
  let snapPayload = null;
  const itemDetails = [
    {
      id: bill.id.slice(-12),
      price: Math.round(Number(amount)),
      quantity: 1,
      name: `${bill.feeType?.name || 'Tagihan'} - ${student.nis}`.slice(0, 50),
    },
  ];
  const customerDetails = {
    first_name: student.fullName,
    email: actor.email || `${student.nis}@siswa.local`,
    phone: student.parentPhone || actor.phone || '08123456789',
  };

  if (!midtransGateway.hasValidMidtransKeys(keys)) {
    await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
    throw ApiError.badRequest(
      'QRIS Midtrans belum dikonfigurasi. Isi MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY di server/.env atau di pengaturan metode QRIS.',
    );
  } else {
    // WAJIB: Core API QRIS → qr_string EMV Midtrans (bukan Snap token / order_id)
    try {
      charge = await midtransGateway.chargeQris({
        orderId,
        grossAmount: amount,
        method,
        customerDetails,
        itemDetails,
      });
      if (!isEmvQrisString(charge.qrString)) {
        await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
        throw ApiError.badRequest(
          'Midtrans tidak mengembalikan QRIS EMV (000201…). QR tidak boleh dibuat dari order_id/snap_token.',
        );
      }
      // Pastikan expiry 24 jam
      const hours = midtransGateway.QRIS_EXPIRY_HOURS || 24;
      if (!charge.expiryTime) {
        charge.expiryTime = new Date(Date.now() + hours * 60 * 60 * 1000);
      }
      // Snap createTransaction (kanal qris+gopay+shopeepay+bank_transfer) — order_id berbeda agar tidak bentrok Core
      try {
        snapPayload = await midtransGateway.createSnapTransaction({
          orderId: `${orderId}-SNAP`,
          grossAmount: amount,
          method,
          customerDetails,
          itemDetails,
          enabledPayments: midtransGateway.DEFAULT_SNAP_ENABLED_PAYMENTS,
        });
        logger.info('Snap Token Created', {
          orderId: `${orderId}-SNAP`,
          hasToken: Boolean(snapPayload?.snapToken),
          enabled_payments: snapPayload?.enabledPayments,
        });
      } catch (snapErr) {
        logger.warn('Snap createTransaction opsional gagal (QR Core tetap dipakai)', snapErr.message);
        //snapPayload = null;
      }
    } catch (coreErr) {
      // Coba ulang dengan MIDTRANS_SANDBOX_* jika tersedia
      const sandboxMethod = midtransGateway.withSandboxKeys(method);
      if (sandboxMethod) {
        try {
          const sandboxOrderId = `${orderId}-SB`;
          charge = await midtransGateway.chargeQris({
            orderId: sandboxOrderId,
            grossAmount: Number(amount),
            method: sandboxMethod,
            customerDetails,
            itemDetails,
          });
        } catch (sandboxErr) {
          await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
          throw ApiError.badRequest(
            `Gagal membuat QRIS Midtrans: ${sandboxErr.message || coreErr.message}. `
            + 'Aktifkan QRIS di MAP Sandbox dan pastikan Server/Client Key benar.',
          );
        }
      } else {
        await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
        throw ApiError.badRequest(
          `Gagal membuat QRIS Midtrans: ${coreErr.message}. `
          + 'Aktifkan QRIS di dashboard.sandbox.midtrans.com dan isi MIDTRANS_SERVER_KEY / MIDTRANS_CLIENT_KEY.',
        );
      }
    }
  }

  const updated = await paymentRepository.updatePaymentWithHistory(
    payment.id,
    {
      transactionId: charge.transactionId,
      qrString: charge.qrString,
      qrUrl: charge.qrUrl,
      expiryTime: charge.expiryTime,
      midtransStatus: charge.midtransStatus,
      snapToken: snapPayload?.snapToken || null,
      redirectUrl: snapPayload?.redirectUrl || null,
      ...(charge.orderId && charge.orderId !== orderId ? { orderId: charge.orderId } : {}),
    },
    {
      note: 'QRIS Midtrans Core EMV (scannable GoPay/DANA/OVO/ShopeePay/BRImo/Livin/BCA/dll)',
      metadata: {
        statusCode: charge.statusCode,
        snap: Boolean(snapPayload),
        snapToken: snapPayload?.snapToken || null,
        redirectUrl: snapPayload?.redirectUrl || null,
        enabled_payments: midtransGateway.DEFAULT_SNAP_ENABLED_PAYMENTS,
        channelInactive: Boolean(snapPayload?.channelInactive),
      },
    },
  );

  await paymentRepository.createMidtransLog({
    paymentId: payment.id,
    orderId,
    eventType: snapPayload ? 'charge_qris_core_and_snap' : 'charge_qris_core',
    payload: { orderId, amount, schoolAccount, enabled_payments: midtransGateway.DEFAULT_SNAP_ENABLED_PAYMENTS },
    response: { core: charge.raw, snap: snapPayload ? { token: snapPayload.snapToken, redirect_url: snapPayload.redirectUrl } : null },
  });

  await recordAudit({ userId: actor.id, action: 'CREATE', entity: 'Payment', entityId: payment.id, req });

  const qr_url = await resolveQrDisplayUrl(charge.qrUrl, charge.qrString, { serverKey: keys.serverKey, preferDataUrl: true });

  if (!qr_url || !isEmvQrisString(charge.qrString)) {
    await prisma.payment.delete({ where: { id: payment.id } }).catch(() => {});
    throw ApiError.badRequest(
      'Kode QR Midtrans tidak tersedia / tidak valid. QR harus dari qr_string/qr_url Midtrans (bukan order_id).',
    );
  }

  const channelInactive = Boolean(snapPayload?.channelInactive);
  const scannable = isEmvQrisString(charge.qrString);
  logger.info('QRIS Loaded', {
    orderId: charge.orderId || orderId,
    expiryTime: charge.expiryTime,
    scannable,
    hasSnapToken: Boolean(snapPayload?.snapToken),
  });

  emitPaymentUpdated({ ...updated, bill: { student } }, {
    paymentType: 'QRIS_MIDTRANS',
    scannable,
    snap: Boolean(snapPayload),
    channelInactive,
  });

  return {
    ...updated,
    qr_string: charge.qrString,
    qr_url: qr_url || charge.qrUrl,
    qrDataUrl: qr_url,
    midtrans_qr_image_url: /^https?:\/\//i.test(String(charge.qrUrl || '')) ? charge.qrUrl : null,
    expiry_time: charge.expiryTime,
    transaction_id: charge.transactionId,
    order_id: charge.orderId || orderId,
    gross_amount: toNumber(amount),
    school_name: env.school.name,
    invoice_no: bill.invoiceNo,
    school_account: schoolAccount,
    sandbox_local: false,
    scannable,
    midtrans_channel_inactive: channelInactive,
    midtrans_hint: channelInactive
      ? 'Snap kanal kosong di MAP, tetapi QRIS Core EMV tetap bisa di-scan aplikasi QRIS Sandbox Simulator / e-wallet Sandbox.'
      : null,
    snap_token: snapPayload?.snapToken || null,
    token: snapPayload?.snapToken || null,
    snap_redirect_url: snapPayload?.redirectUrl || null,
    redirect_url: snapPayload?.redirectUrl || null,
    transaction_status: charge.midtransStatus || 'pending',
    payment_type: 'qris',
    payment_method: 'qris',
    status: updated.status || 'PENDING',
    midtrans_client_key: keys.clientKey || null,
    midtrans_is_production: keys.isProduction,
    enabled_payments: midtransGateway.DEFAULT_SNAP_ENABLED_PAYMENTS,
    qris_interop_channels: midtransGateway.QRIS_INTEROP_CHANNELS,
    midtrans_probe: snapPayload?.probeRaw || null,
    display_mode: 'qris_image',
    created_at: updated.createdAt || new Date(),
    midtrans_simulator_url: !keys.isProduction && scannable
      ? 'https://simulator.sandbox.midtrans.com/openapi/qris/index'
      : null,
  };
}

async function createMidtransTransferPayment(input, actor, req) {
  const method = await loadPaymentMethod(input.paymentMethodId);
  if (!isMidtransTransferMethod(method)) {
    throw ApiError.badRequest('Metode pembayaran bukan transfer Midtrans');
  }

  const { bill, student } = await validateBillForStudent(input.billId, actor);
  const amount = input.amount ?? outstanding(bill);
  if (amount > outstanding(bill) + 0.001) {
    throw ApiError.badRequest(`Nominal melebihi sisa tagihan (${outstanding(bill)})`);
  }

  const schoolAccount = {
    bank: 'BNI',
    accountNo: method.accountNo || '6513009817',
    accountName: method.accountName || 'PAPK SMP PUSPONEGORO BREBES',
  };

  const orderId = generateMidtransOrderId();
  const payment = await paymentRepository.createPaymentWithHistory(
    {
      reference: generatePaymentRef(),
      billId: bill.id,
      paymentMethodId: method.id,
      amount,
      channel: 'TRANSFER',
      paymentType: 'TRANSFER_MIDTRANS',
      gateway: 'midtrans',
      orderId,
      note: input.note || null,
      status: 'PENDING',
    },
    'Transaksi transfer Midtrans dibuat',
  );

  const keys = midtransGateway.resolveKeys(method);
  let charge;
  let sandboxLocal = false;

  if (!midtransGateway.hasValidMidtransKeys(keys)) {
    sandboxLocal = true;
    charge = {
      transactionId: `sandbox-tf-${payment.id}`,
      orderId,
      grossAmount: amount,
      paymentType: 'bank_transfer',
      paymentUrl: null,
      vaNumber: schoolAccount.accountNo,
      bank: schoolAccount.bank,
      expiryTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
      midtransStatus: 'pending',
      statusCode: '201',
      raw: { sandbox_local: true, reason: 'midtrans_keys_invalid', school_account: schoolAccount },
    };
  } else {
    try {
      charge = await midtransGateway.chargeBankTransfer({
        orderId,
        grossAmount: amount,
        method,
        customerDetails: {
          first_name: student.fullName,
          email: actor.email || `${student.nis}@siswa.local`,
          phone: student.parentPhone || actor.phone || '08123456789',
        },
      });
    } catch (err) {
      // Fallback sandbox: arahkan transfer ke rekening resmi sekolah
      sandboxLocal = true;
      charge = {
        transactionId: `sandbox-tf-${payment.id}`,
        orderId,
        grossAmount: amount,
        paymentType: 'bank_transfer',
        paymentUrl: null,
        vaNumber: schoolAccount.accountNo,
        bank: schoolAccount.bank,
        expiryTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
        midtransStatus: 'pending',
        statusCode: '201',
        raw: { sandbox_local: true, reason: err.message || 'midtrans_transfer_failed', school_account: schoolAccount },
      };
    }
  }

  const updated = await paymentRepository.updatePaymentWithHistory(
    payment.id,
    {
      transactionId: charge.transactionId,
      qrString: charge.vaNumber || schoolAccount.accountNo,
      qrUrl: charge.paymentUrl || null,
      expiryTime: charge.expiryTime,
      midtransStatus: charge.midtransStatus,
    },
    {
      note: sandboxLocal
        ? 'Transfer sandbox lokal → rekening BNI sekolah'
        : 'Transfer Midtrans di-generate',
      metadata: { statusCode: charge.statusCode, bank: charge.bank, sandboxLocal },
    },
  );

  await paymentRepository.createMidtransLog({
    paymentId: payment.id,
    orderId,
    eventType: sandboxLocal ? 'charge_sandbox_local' : 'charge',
    payload: { orderId, amount, bank: charge.bank, channel: 'TRANSFER', schoolAccount },
    response: charge.raw,
  });

  await recordAudit({ userId: actor.id, action: 'CREATE', entity: 'Payment', entityId: payment.id, req });
  emitPaymentUpdated({ ...updated, bill: { student } }, { paymentType: 'TRANSFER_MIDTRANS', sandboxLocal });

  return {
    ...updated,
    order_id: orderId,
    transaction_id: charge.transactionId,
    gross_amount: toNumber(amount),
    payment_type: charge.paymentType,
    payment_url: charge.paymentUrl || null,
    va_number: charge.vaNumber || schoolAccount.accountNo,
    bank: charge.bank || schoolAccount.bank,
    expiry_time: charge.expiryTime,
    school_name: env.school.name,
    invoice_no: bill.invoiceNo,
    school_account: schoolAccount,
    sandbox_local: sandboxLocal,
  };
}

async function createPayment(input, actor, req) {
  const method = await loadPaymentMethod(input.paymentMethodId);
  if (isMidtransQrisMethod(method)) return createMidtransPayment(input, actor, req);
  if (isMidtransTransferMethod(method)) return createMidtransTransferPayment(input, actor, req);
  if (isCashPaymentMethod(method)) return createCashPayment(input, actor, req);
  throw ApiError.badRequest('Gunakan portal pembayaran untuk metode transfer dengan bukti');
}

async function getStatus(invoiceRef, actor) {
  let payment = await paymentRepository.findPaymentByInvoiceRef(invoiceRef);
  if (!payment) {
    payment = await paymentRepository.findPaymentByOrderId(invoiceRef);
  }
  if (!payment) throw ApiError.notFound('Pembayaran tidak ditemukan');

  if (actor.role === 'SISWA') {
    const student = await resolveStudent(actor);
    if (payment.bill.studentId !== student.id) throw ApiError.forbidden('Akses ditolak');
  }

  // Webhook delivery is not guaranteed to reach a local/private server. For a
  // pending Midtrans payment, reconcile from the authoritative Status API while
  // the client is polling. The same idempotent finalizer is used as webhooks.
  if (
    payment.status === 'PENDING'
    && payment.orderId
    && isMidtransQrisMethod(payment.paymentMethod)
  ) {
    const keys = midtransGateway.resolveKeys(payment.paymentMethod);
    if (midtransGateway.hasValidMidtransKeys(keys)) {
      try {
        const statusPayload = await midtransGateway.getTransactionStatus(payment.paymentMethod, payment.orderId);
        const transactionStatus = String(statusPayload.transaction_status || '').toLowerCase();
        logger.info('Midtrans Status API reconciliation', {
          paymentId: payment.id,
          orderId: payment.orderId,
          transactionId: statusPayload.transaction_id || null,
          transactionStatus,
          paymentType: statusPayload.payment_type || null,
          settlementTime: statusPayload.settlement_time || null,
        });
        if (midtransGateway.isSettlementStatus(transactionStatus) || transactionStatus === 'success') {
          payment = await finalizeVerifiedPayment(payment, null, null, {
            paidAt: statusPayload.settlement_time ? new Date(statusPayload.settlement_time) : new Date(),
            settlementTime: statusPayload.settlement_time ? new Date(statusPayload.settlement_time) : new Date(),
            fraudStatus: statusPayload.fraud_status || null,
            midtransStatus: transactionStatus,
            transactionId: statusPayload.transaction_id || payment.transactionId,
            orderId: payment.orderId,
            paymentType: statusPayload.payment_type || payment.paymentType || 'qris',
            grossAmount: statusPayload.gross_amount || payment.amount,
            transactionTime: statusPayload.transaction_time ? new Date(statusPayload.transaction_time) : new Date(),
            metadata: statusPayload,
            note: 'Pembayaran Midtrans terverifikasi via Status API reconciliation',
          });
          logger.info('Payment reconciled from Midtrans Status API', {
            paymentId: payment.id,
            orderId: payment.orderId,
            status: payment.status,
          });
        }
      } catch (error) {
        // A transient Midtrans API failure must not make the status endpoint fail;
        // the next two-second poll retries reconciliation.
        logger.warn('Midtrans Status API reconciliation failed', {
          paymentId: payment.id,
          orderId: payment.orderId,
          err: error.message,
        });
      }
    }
  }

  const keys = midtransGateway.resolveKeys(payment.paymentMethod);
  return formatPaymentStatusResponse(payment, {
    serverKey: keys.serverKey,
    clientKey: keys.clientKey,
    isProduction: keys.isProduction,
    probeSnap: midtransGateway.probeSnapEnabledPayments,
  });
}

async function getPaymentMethods() {
  const methods = await paymentRepository.listActivePaymentMethods();
  return methods.map(sanitizeMethodForPortal);
}

async function getHistory(actor, query) {
  const student = await resolveStudent(actor);
  const page = Math.max(1, parseInt(query.page || '1', 10));
  const limit = Math.min(100, parseInt(query.limit || '20', 10));
  const [items, total] = await paymentRepository.listHistoryForStudent(student.id, {
    status: query.status,
    year: query.year,
    page,
    limit,
  });
  return { items, total, page, limit };
}

async function applyPaymentToBill(tx, billId) {
  const bill = await tx.bill.findUnique({
    where: { id: billId },
    include: { payments: { where: { status: 'VERIFIED' } } },
  });
  const paidAmount = bill.payments.reduce((sum, p) => sum + toNumber(p.amount), 0);
  const status = computeStatus({ ...bill, paidAmount });
  await tx.bill.update({ where: { id: billId }, data: { paidAmount, status } });
  return { paidAmount, status };
}

async function finalizeVerifiedPayment(payment, actor, req, meta = {}) {
  const txResult = await prisma.$transaction(async (tx) => {
    // Re-read current payment inside transaction to ensure idempotency and avoid race conditions
    const current = await tx.payment.findUnique({ where: { id: payment.id } });
    if (!current) throw ApiError.notFound('Pembayaran tidak ditemukan');
    if (current.status === 'VERIFIED') {
      // Already processed by another webhook/actor — return fresh payment and flag as alreadyVerified
      const existing = await tx.payment.findUnique({
        where: { id: payment.id },
        include: { bill: { include: { student: true, feeType: true } }, paymentMethod: true },
      });
      return { payment: existing, alreadyVerified: true };
    }

    // Never settle more than the bill's remaining balance. This protects
    // against a second Midtrans order for a bill that was already paid.
    const billForSettlement = await tx.bill.findUnique({
      where: { id: current.billId },
      include: { payments: { where: { status: 'VERIFIED' }, select: { amount: true } } },
    });
    const verifiedAmount = billForSettlement.payments.reduce((sum, item) => sum + toNumber(item.amount), 0);
    const billTotal = toNumber(billForSettlement.amount) - toNumber(billForSettlement.discount);
    const remainingAmount = Math.max(0, billTotal - verifiedAmount);
    if (remainingAmount <= 0 || toNumber(current.amount) > remainingAmount + 0.001) {
      const rejected = await tx.payment.update({
        where: { id: current.id },
        data: {
          status: 'REJECTED',
          midtransStatus: meta.midtransStatus || 'settlement_duplicate',
          rejectionReason: 'Pembayaran melebihi sisa tagihan atau tagihan sudah lunas',
        },
        include: {
          bill: { include: { student: true, feeType: true } },
          paymentMethod: true,
        },
      });
      await tx.paymentHistory.create({
        data: {
          paymentId: current.id,
          status: 'REJECTED',
          amount: current.amount,
          note: 'Pembayaran Midtrans ditolak karena tagihan sudah lunas/kelebihan bayar',
          metadata: meta.metadata || null,
        },
      });
      return { payment: rejected, alreadyProcessed: true };
    }

    // Optionally create payment transaction record atomically (idempotent)
    const transactionId = meta.transactionId || null;
    if (transactionId) {
      await paymentRepository.createPaymentTransaction({
        paymentId: payment.id,
        transactionId,
        orderId: meta.orderId || payment.orderId || null,
        paymentType: meta.paymentType || payment.paymentType || null,
        grossAmount: meta.grossAmount || payment.amount,
        transactionTime: meta.transactionTime || null,
        settlementTime: meta.settlementTime || null,
        fraudStatus: meta.fraudStatus || null,
        status: meta.midtransStatus || 'settlement',
      }, tx);
    }

    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: 'VERIFIED',
        verifiedById: actor?.id || null,
        verifiedAt: new Date(),
        paidAt: meta.paidAt || new Date(),
        settlementTime: meta.settlementTime || null,
        fraudStatus: meta.fraudStatus || null,
        signatureKey: meta.signatureKey || null,
        midtransStatus: meta.midtransStatus || payment.midtransStatus,
        transactionId: transactionId || payment.transactionId,
        note: meta.note || payment.note,
        rejectionReason: null,
      },
      include: {
        bill: { include: { student: true, feeType: true } },
        paymentMethod: true,
      },
    });

    await applyPaymentToBill(tx, payment.billId);
    await tx.paymentHistory.create({
      data: {
        paymentId: payment.id,
        status: 'VERIFIED',
        amount: payment.amount,
        note: meta.note || 'Pembayaran diverifikasi',
        metadata: meta.metadata || null,
      },
    });
    await tx.invoice.upsert({
      where: { paymentId: payment.id },
      create: {
        billId: payment.billId,
        paymentId: payment.id,
        invoiceNo: updated.bill.invoiceNo,
        grossAmount: payment.amount,
        status: 'PAID',
        paidAt: meta.paidAt || new Date(),
      },
      update: {
        status: 'PAID',
        paidAt: meta.paidAt || new Date(),
        grossAmount: payment.amount,
      },
    });
    return { payment: updated, alreadyVerified: false };
  });
  const { payment: resultPayment, alreadyVerified, alreadyProcessed } = txResult;

  if (alreadyVerified || alreadyProcessed) {
    logger.info('finalizeVerifiedPayment: already verified, skipping notifications', { paymentId: payment.id });
    return resultPayment;
  }

  if (actor?.id) {
    await recordAudit({ userId: actor.id, action: 'VERIFY', entity: 'Payment', entityId: payment.id, req });
  }

  if (resultPayment.bill.student.userId) {
    await recordPaymentNotification(
      payment.id,
      resultPayment.bill.student.userId,
      'PAYMENT_VERIFIED',
      FCM_SUCCESS_TITLE,
      FCM_SUCCESS_BODY,
    );
  }

  await notifyTreasurers({
    title: 'Pembayaran Masuk',
    body: `${resultPayment.bill.student.fullName} — ${resultPayment.bill.feeType.name} ${toNumber(resultPayment.amount)} lunas.`,
    type: 'PAYMENT_VERIFIED',
    data: { paymentId: payment.id, billId: payment.billId },
  });
  emitPaymentUpdated(resultPayment, {
    settled: true,
    transactionId: resultPayment.transactionId || resultPayment.transaction_id || null,
    settlementTime: resultPayment.settlementTime || resultPayment.settlement_time || null,
  });
  return resultPayment;
}

async function handleMidtransWebhook(payload) {
  const orderId = payload.order_id;
  if (!orderId) throw ApiError.badRequest('order_id tidak valid');

  const payment = await paymentRepository.findPaymentByOrderId(orderId);
  if (!payment) throw ApiError.notFound('Pembayaran tidak ditemukan');

  const keys = midtransGateway.resolveKeys(payment.paymentMethod);
  let signatureValid = false;
  if (midtransGateway.hasValidMidtransKeys(keys)) {
    signatureValid = Boolean(payload.signature_key)
      && midtransGateway.verifySignature(payload, keys.serverKey);
    if (!signatureValid) {
      logger.warn('Midtrans signature missing or invalid; attempting Status API fallback', {
        orderId,
        hasSignatureKey: Boolean(payload.signature_key),
      });
      await paymentRepository.createPaymentWebhook({
        paymentId: payment.id,
        provider: 'midtrans',
        orderId,
        eventType: String(payload.transaction_status || 'notification'),
        payload,
        signatureValid: false,
        processedAt: new Date(),
      });
      try {
        const statusResp = await midtransGateway.getTransactionStatus(payment.paymentMethod, orderId);
        await paymentRepository.createMidtransLog({
          paymentId: payment.id,
          orderId,
          eventType: 'status-fallback',
          payload: statusResp,
          response: { receivedAt: new Date().toISOString() },
        });
        const respStatus = String(statusResp.transaction_status || statusResp.status || '').toLowerCase();
        if (midtransGateway.isSettlementStatus(respStatus) || respStatus === 'success') {
          const verified = await finalizeVerifiedPayment(payment, null, null, {
            paidAt: statusResp.settlement_time ? new Date(statusResp.settlement_time) : new Date(),
            settlementTime: statusResp.settlement_time ? new Date(statusResp.settlement_time) : new Date(),
            fraudStatus: statusResp.fraud_status || null,
            signatureKey: payload.signature_key || null,
            midtransStatus: respStatus,
            transactionId: statusResp.transaction_id || payload.transaction_id || payment.transactionId,
            orderId: orderId,
            paymentType: statusResp.payment_type || payment.paymentType || 'qris',
            grossAmount: statusResp.gross_amount || payment.amount,
            transactionTime: statusResp.transaction_time ? new Date(statusResp.transaction_time) : new Date(),
            metadata: statusResp,
            note: 'Pembayaran Midtrans terverifikasi via Status API fallback',
          });
          return { payment: verified, settled: true, fallback: true };
        }
      } catch (e) {
        logger.warn('Midtrans Status API fallback failed', { orderId, err: e.message });
      }
      throw ApiError.forbidden('Signature Midtrans tidak valid');
    }
  }

  await paymentRepository.createMidtransLog({
    paymentId: payment.id,
    orderId,
    eventType: 'webhook',
    payload,
    response: { receivedAt: new Date().toISOString() },
  });

  await paymentRepository.createPaymentWebhook({
    paymentId: payment.id,
    provider: 'midtrans',
    orderId,
    eventType: String(payload.transaction_status || 'notification'),
    payload,
    signatureValid,
    processedAt: new Date(),
  });

  // Log full webhook essentials for debugging and audit tracing
  logger.info('Midtrans Webhook payload received', {
    orderId,
    transactionId: payload.transaction_id || null,
    transactionStatus: payload.transaction_status || null,
    fraudStatus: payload.fraud_status || null,
    paymentType: payload.payment_type || null,
    grossAmount: payload.gross_amount || null,
    signatureKey: payload.signature_key || null,
    signatureValid: Boolean(signatureValid),
    receivedAt: new Date().toISOString(),
  });

  if (payment.status === 'VERIFIED') {
    logger.info('Webhook for already-verified payment', { paymentId: payment.id, orderId });
    return { payment, alreadyVerified: true };
  }

  const transactionStatus = String(payload.transaction_status || '').toLowerCase();
  const fraudStatus = payload.fraud_status || null;

  logger.info('Webhook Received', { orderId, transactionStatus, paymentType: payload.payment_type });

  if (midtransGateway.isSettlementStatus(transactionStatus) || transactionStatus === 'success') {
    logger.info('Payment Success', { orderId, transactionId: payload.transaction_id });
    logger.info('QRIS Paid', { orderId, transactionId: payload.transaction_id });
    let verified;
    try {
      verified = await finalizeVerifiedPayment(payment, null, null, {
      paidAt: payload.settlement_time ? new Date(payload.settlement_time) : new Date(),
      settlementTime: payload.settlement_time ? new Date(payload.settlement_time) : new Date(),
      fraudStatus,
      signatureKey: payload.signature_key || null,
      midtransStatus: transactionStatus,
      transactionId: payload.transaction_id || payment.transactionId,
      orderId: orderId,
      paymentType: payload.payment_type || payment.paymentType || 'qris',
      grossAmount: payment.amount,
      transactionTime: payload.transaction_time ? new Date(payload.transaction_time) : new Date(),
      metadata: payload,
      note: 'Pembayaran Midtrans terverifikasi otomatis',
    });
    } catch (e) {
      logger.error('finalizeVerifiedPayment failed', { paymentId: payment.id, orderId, err: e.message });
      throw e;
    }
    return { payment: verified, settled: true };
  }

  if (['deny', 'cancel', 'expire', 'failure'].includes(transactionStatus)) {
    const statusLabel = transactionStatus === 'expire'
      ? 'EXPIRED'
      : (transactionStatus === 'cancel' ? 'CANCELLED' : transactionStatus.toUpperCase());
    if (statusLabel === 'EXPIRED') {
      logger.info('Payment Expired', { orderId });
      logger.info('QRIS Expired', { orderId });
    } else {
      logger.info('Payment Cancelled', { orderId, statusLabel });
      logger.info('QRIS Cancelled/Denied', { orderId, statusLabel });
    }
    const rejected = await paymentRepository.updatePaymentWithHistory(
      payment.id,
      {
        status: 'REJECTED',
        midtransStatus: statusLabel,
        fraudStatus,
        rejectionReason: `Midtrans: ${statusLabel}`,
      },
      { note: `Pembayaran gagal: ${statusLabel}`, metadata: payload },
    );

    if (payment.bill?.student?.userId) {
      await recordPaymentNotification(
        payment.id,
        payment.bill.student.userId,
        'PAYMENT_REJECTED',
        'Pembayaran Ditolak',
        `Pembayaran tagihan gagal: ${transactionStatus}.`,
      );
    }

    emitPaymentUpdated({ ...rejected, bill: payment.bill }, { failed: true });
    return { payment: rejected, failed: true };
  }

  if (transactionStatus === 'challenge') {
    const challenged = await paymentRepository.updatePaymentWithHistory(
      payment.id,
      { midtransStatus: transactionStatus, fraudStatus },
      { note: 'Pembayaran menunggu challenge 3DS / fraud review Midtrans', metadata: payload },
    );
    emitPaymentUpdated({ ...challenged, bill: payment.bill }, { challenge: true });
    return { payment: challenged, challenge: true };
  }

  const pending = await paymentRepository.updatePaymentWithHistory(
    payment.id,
    { midtransStatus: transactionStatus, fraudStatus },
    { note: `Status Midtrans: ${transactionStatus}`, metadata: payload },
  );
  emitPaymentUpdated({ ...pending, bill: payment.bill }, { pending: true });
  return { payment: pending, pending: true };
}

async function approvePayment(paymentId, input, actor, req) {
  return legacyPaymentService.verify(paymentId, input, actor, req);
}

async function rejectPayment(paymentId, input, actor, req) {
  return legacyPaymentService.reject(paymentId, input, actor, req);
}

/**
 * Siswa membatalkan pembayaran yang masih PENDING.
 * Hapus permanen dari PostgreSQL → tagihan kembali status belumbayar / menunggu verifikasi hilang.
 */
async function cancelPendingPayment(paymentId, actor, req) {
  if (!paymentId) throw ApiError.badRequest('ID pembayaran wajib diisi');
  const student = await resolveStudent(actor);

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { bill: { include: { student: true, feeType: true } } },
  });
  if (!payment) throw ApiError.notFound('Pembayaran tidak ditemukan');
  if (payment.bill.studentId !== student.id) {
    throw ApiError.forbidden('Anda hanya dapat membatalkan pembayaran milik sendiri');
  }
  if (payment.status !== 'PENDING') {
    throw ApiError.badRequest('Hanya pembayaran menunggu verifikasi yang dapat dibatalkan');
  }

  logger.info('Payment Cancelled', { paymentId, orderId: payment.orderId, by: 'SISWA' });

  // Hapus permanen — PaymentHistory / MidtransLog ikut cascade / setNull.
  await prisma.payment.delete({ where: { id: paymentId } });

  await recordAudit({
    userId: actor.id,
    action: 'DELETE',
    entity: 'Payment',
    entityId: paymentId,
    metadata: {
      cancelledBy: 'SISWA',
      billId: payment.billId,
      previousStatus: 'PENDING',
      reason: 'Dibatalkan siswa pada konfirmasi pembayaran',
    },
    req,
  });

  const billStatus = payment.bill.status === 'PAID' || payment.bill.status === 'WAIVED'
    ? payment.bill.status
    : (Number(payment.bill.paidAmount || 0) > 0 ? 'PARTIAL' : 'UNPAID');

  emitPaymentUpdated(
    {
      id: paymentId,
      billId: payment.billId,
      status: 'REJECTED',
      bill: payment.bill,
    },
    { cancelled: true, billStatus },
  );
  emitCatalogChanged({
    reason: 'payment_cancelled',
    paymentId,
    billId: payment.billId,
    billStatus,
  });

  // Ensure billing catalog is refreshed for treasurer and students
  emitCatalogChanged({ reason: 'payment_cancelled_sync', paymentId, billId: payment.billId, billStatus });

  return {
    paymentId,
    billId: payment.billId,
    bill_status: billStatus,
    cancelled: true,
    message: 'Pembayaran dibatalkan. Tagihan kembali belum dibayar.',
  };
}

async function streamInvoicePdf(paymentId, actor, res) {
  const payment = await paymentRepository.findPaymentById(paymentId);
  if (!payment) throw ApiError.notFound('Pembayaran tidak ditemukan');

  if (actor.role === 'SISWA') {
    const student = await resolveStudent(actor);
    if (payment.bill.studentId !== student.id) throw ApiError.forbidden('Akses ditolak');
  }

  const doc = new PDFDocument({ margin: 50, size: 'A4' });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="bukti-${payment.reference}.pdf"`);
  doc.pipe(res);

  const logoPath = path.resolve(__dirname, '../../assets/pospay-logo.png');
  try {
    doc.image(logoPath, 50, 45, { width: 48, height: 48 });
  } catch {
    drawPospayLogo(doc, 50, 45, 48);
  }

  doc.fontSize(16).fillColor('#0056D2').text(env.school.name, 110, 50);
  doc.fontSize(11).fillColor('#333333').text('Bukti Pembayaran POSPAY', 110, 72);
  doc.moveDown(2);

  const className = payment.bill.student?.schoolClass?.name || '-';
  const paidDate = payment.verifiedAt || payment.paidAt || payment.createdAt;
  const statusLabel = payment.status === 'VERIFIED' ? 'LUNAS' : payment.status;

  const rows = [
    ['Nomor Invoice', payment.bill.invoiceNo],
    ['Referensi', payment.reference],
    ['Nama Siswa', payment.bill.student.fullName],
    ['NIS', payment.bill.student.nis],
    ['Kelas', className],
    ['Jenis Tagihan', payment.bill.feeType?.name || '-'],
    ['Nominal', `Rp ${toNumber(payment.amount).toLocaleString('id-ID')}`],
    ['Metode Pembayaran', payment.paymentMethod?.name || payment.channel],
    ['Tanggal Bayar', paidDate.toLocaleString('id-ID')],
    ['Status', statusLabel],
  ];

  if (payment.orderId) rows.push(['Order ID', payment.orderId]);
  if (payment.transactionId) rows.push(['Transaction ID', payment.transactionId]);

  doc.fontSize(10).fillColor('#000000');
  rows.forEach(([label, value]) => {
    doc.font('Helvetica-Bold').text(`${label}:`, { continued: true });
    doc.font('Helvetica').text(` ${value}`);
  });

  const qrPayload = payment.transactionId || payment.orderId || payment.reference;
  if (qrPayload && payment.status === 'VERIFIED') {
    try {
      const qrBuffer = await QRCode.toBuffer(qrPayload, { width: 120, margin: 1 });
      doc.moveDown();
      doc.font('Helvetica-Bold').fontSize(9).text('QR Transaksi:');
      doc.image(qrBuffer, 50, doc.y, { width: 100 });
      doc.moveDown(6);
    } catch {
      /* skip */
    }
  }

  doc.moveDown();
  doc.fontSize(8).fillColor('#666666').text(`Dicetak ${new Date().toLocaleString('id-ID')} — POSPAY`, { align: 'center' });
  doc.end();
}

module.exports = {
  isMidtransQrisMethod,
  isMidtransTransferMethod,
  isCashPaymentMethod,
  sanitizeMethodForPortal,
  createPayment,
  createCashPayment,
  createMidtransPayment,
  createMidtransTransferPayment,
  getStatus,
  getPaymentMethods,
  getHistory,
  handleMidtransWebhook,
  approvePayment,
  rejectPayment,
  cancelPendingPayment,
  streamInvoicePdf,
  finalizeVerifiedPayment,
};
