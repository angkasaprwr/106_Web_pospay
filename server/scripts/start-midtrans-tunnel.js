#!/usr/bin/env node
/**
 * Expose only the local Express API to Midtrans.
 * Frontends continue using their local Vite URLs and local proxy.
 */
const localtunnel = require('localtunnel');

const port = Number(process.env.API_PORT || 4000);
const localHost = process.env.API_HOST || '127.0.0.1';
const tunnelHost = process.env.LOCALTUNNEL_HOST || undefined;

async function start() {
  const tunnel = await localtunnel({
    port,
    local_host: localHost,
    ...(tunnelHost ? { host: tunnelHost } : {}),
  });
  const webhookUrl = `${tunnel.url}/api/payment/webhook`;

  console.log('POSPAY Midtrans webhook tunnel aktif');
  console.log(`Backend lokal:       http://${localHost}:${port}`);
  console.log(`Webhook Midtrans:    ${webhookUrl}`);
  console.log('Frontend siswa:      http://127.0.0.1:5174');
  console.log('Frontend bendahara:  http://127.0.0.1:5173');
  console.log('');
  console.log('Masukkan hanya URL Webhook Midtrans ke Dashboard Sandbox:');
  console.log(webhookUrl);

  tunnel.on('error', (error) => {
    console.error(`Tunnel error: ${error.message}`);
  });
  tunnel.on('close', () => {
    console.error('Tunnel ditutup');
  });
}

start().catch((error) => {
  console.error(`Gagal membuat tunnel: ${error.message}`);
  process.exitCode = 1;
});
