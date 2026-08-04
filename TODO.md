# TODO — Import Data Siswa (POSPAY)

## Goal
Bendahara mengimpor data siswa dari file Excel (.xlsx/.xls) → otomatis membuat data siswa + akun login (username=NIS, password=NIS-KELAS, bcrypt-hash) dalam satu transaksi atomik, dengan validasi, laporan hasil, dan progress indicator.

## Backend (server/src/modules/students)
- [x] Buat `student.import.service.js` (parser Excel + validasi + laporan)
- [x] Tambah endpoint `POST /students/import` di `student.routes.js`
- [x] Tambah controller `importStudents` di `student.controller.js`
- [x] Tambah upload middleware (multer memory) untuk .xlsx/.xls di route
- [x] Tambah endpoint `GET /students/template` (unduh template .xlsx via exceljs)

## Frontend (apps/bendahara/src/pages/Students.jsx)
- [x] Ubah `handleImport` menjadi upload .xlsx via FormData
- [x] Tambah progress indicator / loading state (`importing`)
- [x] Tambah modal ringkasan hasil import (`importReport`)
- [x] Perbarui `downloadTemplate` menjadi unduh .xlsx dari endpoint backend

## Testing
- [ ] Import 1 data siswa
- [ ] Import puluhan-ratusan data
- [ ] Import data lengkap
- [ ] Import data kosong
- [ ] Import NIS duplikat
- [ ] Import username sudah ada
- [ ] Import format salah
- [ ] Import header tidak sesuai
- [ ] Import file besar
- [ ] Import data valid semua
- [ ] Import data campuran
- [ ] Login akun baru (username=NIS, password=NIS-KELAS)
- [ ] Verifikasi password hash
- [ ] Verifikasi relasi & rollback
- [ ] Verifikasi tidak ada error di console/server
