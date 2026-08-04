const { asyncHandler } = require('../../core/asyncHandler');
const { ok, created, paginated } = require('../../core/ApiResponse');
const { ApiError } = require('../../core/ApiError');
const service = require('./student.service');
const { importStudents: runImport, buildTemplateWorkbook } = require('./student.import.service');

const list = asyncHandler(async (req, res) => {
  const { items, ...meta } = await service.list(req.validatedQuery);
  return paginated(res, items, meta, 'Daftar siswa');
});

const detail = asyncHandler(async (req, res) => {
  const student = await service.getById(req.params.id);
  return ok(res, student);
});

const create = asyncHandler(async (req, res) => {
  const student = await service.create(req.body, req.user.id, req);
  return created(res, student, 'Siswa berhasil ditambahkan');
});

const update = asyncHandler(async (req, res) => {
  const student = await service.update(req.params.id, req.body, req.user.id, req);
  return ok(res, student, 'Data siswa diperbarui');
});

const remove = asyncHandler(async (req, res) => {
  await service.remove(req.params.id, req.user.id, req);
  return ok(res, null, 'Siswa dihapus');
});

const lookupByNisn = asyncHandler(async (req, res) => {
  const student = await service.findByNisn(req.validatedQuery.nisn);
  return ok(res, student, 'Siswa ditemukan berdasarkan NISN');
});

const resetPassword = asyncHandler(async (req, res) => {
  const result = await service.resetPassword(req.params.id, req.body.newPassword, req.user.id, req);
  return ok(res, result, 'Password siswa direset');
});

const toggleAccount = asyncHandler(async (req, res) => {
  await service.toggleAccount(req.params.id, !!req.body.isActive, req.user.id, req);
  return ok(res, null, 'Status akun diperbarui');
});

const nextNis = asyncHandler(async (req, res) => {
  const nis = await service.generateNextNis();
  return ok(res, { nis });
});

const importStudents = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('File Excel wajib diunggah');
  const report = await runImport(req.file.buffer, req.user.id, req);
  return ok(res, report, 'Import siswa selesai');
});

const downloadTemplate = asyncHandler(async (req, res) => {
  const buffer = await buildTemplateWorkbook();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="template-import-siswa-pospay.xlsx"');
  res.send(Buffer.from(buffer));
});

const addStudent = async (req, res) => {
  const { nama, nis, username, kelas, ...otherData } = req.body;

  try {
    // Validasi NIS dan Username unik
    const existingStudent = await prisma.student.findUnique({ where: { nis } });
    if (existingStudent) return res.status(400).json({ error: "NIS sudah terdaftar." });
    
    const existingUser = await prisma.user.findUnique({ where: { username } });
    if (existingUser) return res.status(400).json({ error: "Username sudah digunakan." });

    // Gunakan Transaction untuk memastikan konsistensi
    const result = await prisma.$transaction(async (tx) => {
      // 1. Buat Data Siswa
      const newStudent = await tx.student.create({
        data: { nama, nis, kelas, ...otherData }
      });

      // 2. Buat Akun User untuk Siswa
      const newUser = await tx.user.create({
        data: {
          username: username || nis, // Default username menggunakan NIS
          password: hashedPassword, // Jangan lupa di-hash sebelumnya
          role: 'SISWA',
          student_id: newStudent.id,
          status: 'AKTIF'
        }
      });

      return { student: newStudent, user: newUser };
    });

    if (process.env.NODE_ENV === 'development') {
      console.debug('[DEBUG] Sukses tambah siswa & akun:', result.student.id);
    }

    res.status(201).json({ message: "Data siswa dan akun berhasil dibuat", data: result });
  } catch (error) {
    if (process.env.NODE_ENV === 'development') console.error('[ERROR] addStudent:', error);
    res.status(500).json({ error: "Terjadi kesalahan pada server." });
  }
};

// server/src/modules/students/student.controller.js
const updateStudent = async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;

  try {
    // Transaksi jika mengupdate student dan user account secara bersamaan
    await prisma.$transaction(async (tx) => {
      const updatedStudent = await tx.student.update({
        where: { id: parseInt(id) },
        data: updateData
      });

      // Sinkronisasi status akun jika diperlukan
      if (updateData.status) {
         await tx.user.updateMany({
           where: { student_id: parseInt(id) },
           data: { status: updateData.status }
         });
      }
    });

    res.status(200).json({ message: "Data siswa berhasil diperbarui." });
  } catch (error) {
    if (error.code === 'P2025') { // Prisma error code untuk record not found
      return res.status(404).json({ error: "Siswa tidak ditemukan atau telah dihapus." });
    }
    res.status(500).json({ error: "Gagal menyimpan perubahan." });
  }
};
module.exports = { list, detail, create, update, remove, lookupByNisn, resetPassword, toggleAccount, nextNis, importStudents, downloadTemplate };
