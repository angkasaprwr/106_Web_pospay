#!/usr/bin/env node
// simulate-midtrans-webhook.js
// Usage:
// node simulate-midtrans-webhook.js --url=http://127.0.0.1:4000/api/payment/webhook --order=ORDER_ID --transaction=TXN_ID --amount=10000 --status=settlement --serverKey=SB-Mid-server-... [--statusCode=200] [--paymentType=qris] [--fraudStatus=accept] [--no-signature]

const { URL } = require('url');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

function parseArgs() {
  const args = {};
  process.argv.slice(2).forEach((a) => {
    const [k, v] = a.split('=');
    const key = k.replace(/^--/, '');
    args[key] = v === undefined ? true : v;
  });
  return args;
}

function sha512Hex(input) {
  return crypto.createHash('sha512').update(input).digest('hex');
}

async function sendJson(urlStr, obj) {
  const url = new URL(urlStr);
  const body = JSON.stringify(obj);
  const opts = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    },
  };
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, opts, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
    });
    req.on('error', (err) => reject(err));
    req.write(body);
    req.end();
  });
}

(async () => {
  const argv = parseArgs();
  const url = argv.url || process.env.WEBHOOK_URL || 'http://127.0.0.1:4000/api/payment/webhook';
  const orderId = argv.order || argv.order_id || process.env.ORDER_ID;
  const transactionId = argv.transaction || argv.transaction_id || `txn-${Date.now()}`;
  const grossAmount = String(argv.amount || argv.gross_amount || '10000');
  const transactionStatus = argv.status || argv.transaction_status || 'settlement';
  const statusCode = String(argv.statusCode || argv.status_code || '200');
  const paymentType = argv.paymentType || argv.payment_type || 'qris';
  const fraudStatus = argv.fraudStatus || argv.fraud_status || 'accept';
  const serverKey = argv.serverKey || process.env.MIDTRANS_SERVER_KEY || '';
  const noSignature = Boolean(argv['no-signature']);

  if (!orderId) {
    console.error('Missing --order=ORDER_ID (order_id). You must supply an existing order_id from your payment row.');
    process.exit(2);
  }

  let signatureKey = null;
  if (!noSignature && serverKey) {
    signatureKey = sha512Hex(`${orderId}${statusCode}${grossAmount}${serverKey}`);
  }

  const nowIso = new Date().toISOString();
  const payload = {
    order_id: orderId,
    transaction_id: transactionId,
    transaction_status: transactionStatus,
    payment_type: paymentType,
    gross_amount: grossAmount,
    status_code: statusCode,
    fraud_status: fraudStatus,
    signature_key: signatureKey,
    settlement_time: nowIso,
    transaction_time: nowIso,
  };

  console.log('POST ->', url);
  console.log('Payload:', JSON.stringify(payload, null, 2));

  try {
    const res = await sendJson(url, payload);
    console.log('Response status:', res.statusCode);
    console.log('Response body:', res.body);
  } catch (err) {
    console.error('Request failed:', err.message || err);
    process.exit(1);
  }
})();
