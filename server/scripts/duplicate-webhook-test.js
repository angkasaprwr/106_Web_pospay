#!/usr/bin/env node
// Replay one settlement notification more than once to verify webhook idempotency.
// Usage:
// node server/scripts/duplicate-webhook-test.js --order=ORDER_ID --transaction=TX_ID --amount=10000 --serverKey=SERVER_KEY --times=2

const { URL } = require('url');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

function parseArgs() {
  return process.argv.slice(2).reduce((args, item) => {
    const [key, ...value] = item.replace(/^--/, '').split('=');
    args[key] = value.length ? value.join('=') : true;
    return args;
  }, {});
}

function postJson(urlString, payload) {
  const url = new URL(urlString);
  const body = JSON.stringify(payload);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (response) => {
      let responseBody = '';
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => resolve({ statusCode: response.statusCode, body: responseBody }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

(async () => {
  const args = parseArgs();
  const orderId = args.order || args.order_id || process.env.ORDER_ID;
  const transactionId = args.transaction || args.transaction_id || `txn-duplicate-${Date.now()}`;
  const amount = String(args.amount || args.gross_amount || '10000');
  const statusCode = String(args.statusCode || args.status_code || '200');
  const serverKey = args.serverKey
    || process.env.MIDTRANS_SANDBOX_SERVER_KEY
    || process.env.MIDTRANS_SERVER_KEY
    || '';
  const times = Math.max(2, Number.parseInt(args.times || '2', 10));
  const url = args.url || process.env.WEBHOOK_URL || 'http://127.0.0.1:4000/api/payment/webhook';

  if (!orderId) {
    throw new Error('Missing --order=ORDER_ID');
  }

  const timestamp = new Date().toISOString();
  const signatureKey = serverKey
    ? crypto.createHash('sha512').update(`${orderId}${statusCode}${amount}${serverKey}`).digest('hex')
    : null;
  const payload = {
    order_id: orderId,
    transaction_id: transactionId,
    transaction_status: 'settlement',
    payment_type: 'qris',
    gross_amount: amount,
    status_code: statusCode,
    fraud_status: 'accept',
    signature_key: signatureKey,
    settlement_time: timestamp,
    transaction_time: timestamp,
  };

  for (let index = 1; index <= times; index += 1) {
    const response = await postJson(url, payload);
    console.log(`Webhook ${index}/${times}: HTTP ${response.statusCode} ${response.body}`);
  }
})();
