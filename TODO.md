# TODO — Perbaikan Validasi Nominal & AI Chatbot (POSPAY)

## Goal
1. Validasi nominal jenis tagihan (maks Rp200.000, min Rp1) pada frontend & backend.
2. Peningkatan AI Chatbot mode Assistant agar open-domain, kontekstual, multi-turn.

## Modul 1: Validasi Nominal Jenis Tagihan (maks Rp200.000)
- [ ] Backend: `masterdata.validation.js` — konstanta MAX/MIN + validasi `feeTypeSchema.defaultAmount`
- [ ] Backend: `bill.validation.js` — validasi `amount` create/bulk/update
- [ ] Backend: `masterdata.service.js` — guard nominal di `feeTypes.create/update`
- [ ] Backend: `bill.service.js` — guard nominal di `create/bulkCreate/update`
- [ ] Frontend: `FeeTypeManagementSection.jsx` — format Rupiah, validasi real-time, disable tombol, max/min
- [ ] Frontend: `DaftarTagihanTab.jsx` — validasi nominal Buat/Bulk/Edit Tagihan

## Modul 2: AI Chatbot
- [ ] Backend: `chatbot.service.js` — tulis ulang system prompt (open-domain, konteks, sopan)
- [ ] Backend: `knowledge.service.js` — perbaiki fallback agar tidak selalu "tidak mengerti"

## Testing
- [ ] Tambah nominal < 200.000
- [ ] Tambah nominal tepat 200.000
- [ ] Tambah nominal > 200.000 (ditolak)
- [ ] Edit nominal > 200.000 (ditolak)
- [ ] Validasi frontend (browser)
- [ ] Validasi backend/API (Postman)
- [ ] Chatbot pembayaran sekolah
- [ ] Chatbot pertanyaan umum
- [ ] Chatbot multi-turn
- [ ] Chatbot typo ringan
- [ ] Chatbot info tidak tersedia
- [ ] Regression test modul lain
