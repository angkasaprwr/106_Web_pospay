const ExcelJS = require('exceljs');
const bcrypt = require('bcryptjs');
const { prisma } = require('../../config/prisma');
const { ApiError } = require('../../core/ApiError');
const { logger } = require('../../utils/logger');
const { emitStudentChanged } = require('../../services/socket.service');
const { recordAudit } = require('../audit/audit.service');

/**
 * Template kolom yang diharapkan pada file Excel import siswa.
 * Urutan ini menentukan pemetaan kolom → field model.
 */
const EXPECTED_HEADERS = [
  'NIS',
  'NISN',
  'NAMA LENGKAP',
  'KELAS',
  'JENIS KELAMIN',
  'NAMA ORANG TUA',
  'NO HP ORANG TUA',
  'ALAMAT',
];

const MAX_IMPORT_ROWS = 5000;
const VALID_GENDERS = ['L', 'P'];

/** Normalisasi header agar pemetaan tidak peka huruf besar/kecil maupun spasi berlebih. */
function normalizeHeader(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

/**
 * Validasi struktur kolom file sesuai template.
 * Mengembalikan array pesan error (kosong jika valid).
 */
function validateHeaders(headers) {
  const errors = [];
  if (!headers || headers.length < 4) {
    return ['Struktur kolom tidak sesuai template. Minimal kolom: NIS, NAMA LENGKAP, KELAS, JENIS KELAMIN.'];
  }
  const normalizedHeaders = headers.map(normalizeHeader);
  const required = ['NIS', 'NAMA LENGKAP', 'KELAS'];
  required.forEach((req) => {
    if (!normalizedHeaders.includes(req)) {
      errors.push(`Kolom wajib "${req}" tidak ditemukan pada header file.`);
    }
  });
  return errors;
}

/**
 * Parse file Excel (.xlsx/.xls) dari buffer menjadi array baris mentah.
 * Menggunakan row 1 sebagai header.
 */
async function parseWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (e) {
    logger.warn('Excel parse gagal', e.message);
    throw ApiError.badRequest('File tidak dapat dibaca. Pastikan file berupa Excel (.xlsx/.xls) yang valid.');
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw ApiError.badRequest('File Excel kosong atau tidak memiliki sheet.');

  const rows = [];
  const headerRow = worksheet.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    headers.push(cell.text);
  });

  // Mulai dari baris 2 (data)
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      values.push(cell.text);
    });
    rows.push({ rowNumber, values });
  });

  return { headers, rows };
}

/** Map nilai baris ke objek data berdasarkan posisi header. */
function mapRowToData(headers, rowValues) {
  const normalized = headers.map(normalizeHeader);
  const pick = (header) => {
    const idx = normalized.indexOf(header);
    return idx >= 0 ? (rowValues[idx] || '').toString().trim() : '';
  };
  return {
    nis: pick('NIS'),
    nisn: pick('NISN'),
    fullName: pick('NAMA LENGKAP'),
    className: pick('KELAS'),
    gender: (pick('JENIS KELAMIN') || '').toUpperCase(),
    parentName: pick('NAMA ORANG TUA'),
    parentPhone: pick('NO HP ORANG TUA'),
    address: pick('ALAMAT'),
  };
}

/** Validasi satu baris data. Mengembalikan array pesan error. */
function validateRow(data, classMap, seenNis, seenUsername) {
  const errors = [];
  if (!data.nis) errors.push('NIS tidak boleh kosong.');
  if (!data.fullName) errors.push('Nama lengkap tidak boleh kosong.');
  if (!data.className) errors.push('Kelas wajib diisi.');
  if (data.gender && !VALID_GENDERS.includes(data.gender)) {
    errors.push('Jenis kelamin harus L atau P.');
  }
  if (data.nisn && !/^\d{10}$/.test(data.nisn)) {
    errors.push('NISN harus berupa 10 digit angka.');
  }

  // Duplikat dalam satu file
  if (data.nis && seenNis.has(data.nis)) {
    errors.push(`NIS ${data.nis} duplikat di dalam file.`);
  }
  if (data.nis && seenUsername.has(data.nis)) {
    errors.push(`Username (NIS) ${data.nis} sudah digunakan di baris lain.`);
  }

  // Kelas harus terdaftar di database
  if (data.className && !classMap[data.className]) {
    errors.push(`Kelas "${data.className}" tidak ditemukan di sistem.`);
  }

  return errors;
}

/** Bangun password default: NIS-KELAS. */
function buildDefaultPassword(nis, className) {
  return `${nis}-${className}`;
}

/**
 * Proses import data siswa secara atomik.
 * - Membaca seluruh baris valid.
 * - Membuat akun user (username=NIS, password=NIS-KELAS di-hash bcrypt, role=SISWA, isActive=true).
 * - Membuat data siswa dalam satu transaksi database.
 * - Mengembalikan laporan hasil import.
 */
async function importStudents(buffer, actorId, req) {
  const { headers, rows } = await parseWorkbook(buffer);

  const headerErrors = validateHeaders(headers);
  if (headerErrors.length) {
    throw ApiError.badRequest(headerErrors.join(' '), headerErrors.map((m) => ({ message: m })));
  }

  if (rows.length === 0) {
    throw ApiError.badRequest('File tidak berisi data siswa (hanya header).');
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw ApiError.badRequest(`Jumlah baris melebihi batas maksimal (${MAX_IMPORT_ROWS} baris).`);
  }

  // Siapkan data konteks: kelas yang tersedia + NIS yang sudah ada di DB.
  const classes = await prisma.schoolClass.findMany({ select: { id: true, name: true } });
  const classMap = {};
  classes.forEach((c) => { classMap[c.name] = c.id; });

  const existingNis = await prisma.student.findMany({ select: { nis: true } });
  const existingNisSet = new Set(existingNis.map((s) => s.nis));

  const existingUsernames = await prisma.user.findMany({ select: { username: true } });
  const existingUsernameSet = new Set(existingUsernames.map((u) => u.username));

  const seenNis = new Set();
  const seenUsername = new Set();

  const parsedRows = rows.map((row) => {
    const data = mapRowToData(headers, row.values);

    // Validasi per-baris
    const rowErrors = validateRow(data, classMap, seenNis, seenUsername);

    // Cek konflik dengan database
    if (data.nis && existingNisSet.has(data.nis)) {
      rowErrors.push(`NIS ${data.nis} sudah terdaftar di database (dilewati).`);
    }
    if (data.nis && existingUsernameSet.has(data.nis)) {
      rowErrors.push(`Username (NIS) ${data.nis} sudah digunakan di database (dilewati).`);
    }

    if (data.nis) seenNis.add(data.nis);
    if (data.nis) seenUsername.add(data.nis);

    return { rowNumber: row.rowNumber, data, errors: rowErrors };
  });

  // Baris valid (tanpa error)
  const validRows = parsedRows.filter((r) => r.errors.length === 0);
  const invalidRows = parsedRows.filter((r) => r.errors.length > 0);

  // Proses baris valid dalam satu transaksi atomik.
  let accountsCreated = 0;
  let studentsCreated = 0;
  const imported = [];

  if (validRows.length > 0) {
    await prisma.$transaction(async (tx) => {
      for (const row of validRows) {
        const { data } = row;
        const classId = classMap[data.className];
        const rawPassword = buildDefaultPassword(data.nis, data.className);
        const hashedPassword = await bcrypt.hash(rawPassword, 10);

        const user = await tx.user.create({
          data: {
            username: data.nis,
            password: hashedPassword,
            fullName: data.fullName,
            phone: data.parentPhone || null,
            role: 'SISWA',
            isActive: true,
          },
        });
        accountsCreated += 1;

        const student = await tx.student.create({
          data: {
            nis: data.nis,
            nisn: data.nisn || null,
            fullName: data.fullName,
            gender: data.gender || null,
            classId,
            parentName: data.parentName || null,
            parentPhone: data.parentPhone || null,
            address: data.address || null,
            userId: user.id,
            enrolledAt: new Date(),
          },
        });
        studentsCreated += 1;
        imported.push({ id: student.id, nis: data.nis, fullName: data.fullName });
      }
    });
  }

  // Audit hanya untuk data yang berhasil (hindari massive request).
  for (const item of imported) {
    await recordAudit({ userId: actorId, action: 'CREATE', entity: 'Student', entityId: item.id, req }).catch(() => {});
  }

  // Emit event realtime (ringkas, bukan per-siswa).
  if (imported.length > 0) {
    emitStudentChanged('imported', { id: 'bulk', count: imported.length });
  }

  const report = {
    total: parsedRows.length,
    imported: imported.length,
    accountsCreated,
    studentsCreated,
    skipped: invalidRows.length,
    failed: invalidRows.length,
    errors: invalidRows.map((r) => ({
      row: r.rowNumber,
      nis: r.data.nis || '',
      fullName: r.data.fullName || '',
      errors: r.errors,
    })),
  };

  logger.info('Import siswa selesai', { report });
  return report;
}

/**
 * Bangun workbook template Excel (.xlsx) untuk import siswa.
 * Baris pertama berisi header template, baris kedua berisi contoh pengisian.
 * Mengembalikan Buffer workbook.
 */
async function buildTemplateWorkbook() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Template Import Siswa');

  sheet.columns = EXPECTED_HEADERS.map((h) => ({ header: h, key: h, width: 24 }));

  // Header styling
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
  sheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };

  // Contoh baris
  sheet.addRow({
    NIS: '240101001',
    NISN: '1234567890',
    'NAMA LENGKAP': 'Nama Siswa Contoh',
    KELAS: '7A',
    'JENIS KELAMIN': 'L',
    'NAMA ORANG TUA': 'Nama Orang Tua',
    'NO HP ORANG TUA': '081234567890',
    ALAMAT: 'Alamat lengkap siswa',
  });

  // Catatan penting di bawah data
  sheet.addRow([]);
  sheet.addRow(['Catatan:']);
  sheet.addRow(['- NIS diisi nomor induk siswa (menjadi username login).']);
  sheet.addRow(['- Password default login: NIS-KELAS (contoh: 240101001-7A).']);
  sheet.addRow(['- Kolom KELAS harus sesuai dengan nama kelas yang ada di sistem (contoh: 7A, 8B, 9C).']);
  sheet.addRow(['- JENIS KELAMIN diisi L atau P.']);
  sheet.addRow(['- NISN opsional, harus 10 digit angka.']);

  return workbook.xlsx.writeBuffer();
}

module.exports = { importStudents, EXPECTED_HEADERS, validateHeaders, buildDefaultPassword, buildTemplateWorkbook };
