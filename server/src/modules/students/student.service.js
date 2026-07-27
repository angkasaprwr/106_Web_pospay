const bcrypt = require('bcryptjs');
const { prisma } = require('../../config/prisma');
const { ApiError } = require('../../core/ApiError');
const { env } = require('../../config/env');
const { logger } = require('../../utils/logger');
const { studentRepository } = require('./student.repository');
const { recordAudit } = require('../audit/audit.service');
const { emitStudentChanged } = require('../../services/socket.service');

function cleanData(input) {
  const data = { ...input };
  delete data.createAccount;
  delete data.password;
  
  // Ubah string kosong ("") menjadi null agar tidak melanggar tipe data / unique constraint database
  ['nis', 'nisn', 'classId', 'gender', 'phone', 'parentName', 'parentPhone', 'address'].forEach((k) => {
    if (data[k] === '' || data[k] === undefined) data[k] = null;
  });

  if (data.nisn) data.nisn = data.nisn.trim();
  if (data.nis) data.nis = data.nis.trim();
  if (data.birthDate) data.birthDate = new Date(data.birthDate);
  
  return data;
}

async function generateNextNis() {
  const year = new Date().getFullYear().toString().slice(-2);
  const prefix = `${year}01`;
  const latest = await prisma.student.findFirst({
    where: { nis: { startsWith: prefix } },
    orderBy: { nis: 'desc' },
    select: { nis: true },
  });
  const nextSeq = latest ? Number(latest.nis.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(nextSeq).padStart(5, '0')}`;
}

async function list(query) {
  return studentRepository.list(query);
}

async function getById(id) {
  const student = await studentRepository.detail(id);
  if (!student) throw ApiError.notFound('Siswa tidak ditemukan');
  return student;
}

async function findByNisn(nisn) {
  const student = await studentRepository.findByNisn(nisn);
  if (!student) throw ApiError.notFound('Siswa tidak ditemukan');
  return student;
}

async function create(input, actorId, req) {
  const nis = (input.nis || '').trim() || await generateNextNis();
  const existing = await studentRepository.findByNis(nis);
  if (existing) throw ApiError.conflict('NIS sudah terdaftar');

  const result = await prisma.$transaction(async (tx) => {
    let userId = null;
    if (input.createAccount !== false) {
      const existingUser = await tx.user.findUnique({ where: { username: nis } });
      if (existingUser) {
        if (existingUser.role !== 'SISWA') {
          throw ApiError.conflict('Username (NIS) sudah digunakan akun lain');
        }
        const linkedStudent = await tx.student.findFirst({ where: { userId: existingUser.id } });
        if (linkedStudent) {
          throw ApiError.conflict('Akun siswa dengan NIS ini sudah terhubung ke data siswa lain');
        }
        const rawPassword = (input.password || '').trim();
        if (rawPassword && rawPassword.length >= 6) {
          const hashed = await bcrypt.hash(rawPassword, 10);
          await tx.user.update({
            where: { id: existingUser.id },
            data: { password: hashed, fullName: input.fullName, phone: input.phone || null, isActive: true },
          });
        } else {
          await tx.user.update({
            where: { id: existingUser.id },
            data: { fullName: input.fullName, phone: input.phone || null, isActive: true },
          });
        }
        userId = existingUser.id;
      } else {
        const rawPassword = (input.password || '').trim();
        if (!rawPassword || rawPassword.length < 6) {
          throw ApiError.badRequest('Password wajib diisi (minimal 6 karakter)');
        }
        const hashed = await bcrypt.hash(rawPassword, 10);
        const user = await tx.user.create({
          data: {
            username: nis,
            password: hashed,
            fullName: input.fullName,
            phone: input.phone || null,
            role: 'SISWA',
            isActive: true,
          },
        });
        userId = user.id;
      }
    }

    return tx.student.create({
      data: { ...cleanData({ ...input, nis }), userId, enrolledAt: input.enrolledAt || new Date() },
      include: { schoolClass: true, user: { select: { id: true, username: true } } },
    });
  });

  await recordAudit({ userId: actorId, action: 'CREATE', entity: 'Student', entityId: result.id, req });
  emitStudentChanged('created', result);
  return result;
}

async function update(id, input, actorId, req) {
  const existing = await getById(id);
  const data = cleanData(input);

  // Validasi keunikan NIS jika diubah, mengecualikan ID siswa saat ini
  if (data.nis && data.nis !== existing.nis) {
    const conflictNis = await prisma.student.findFirst({
      where: { nis: data.nis, NOT: { id } }
    });
    if (conflictNis) {
      throw ApiError.conflict('NIS sudah digunakan oleh siswa lain.');
    }
  }

  // Validasi keunikan NISN jika diisi dan diubah, mengecualikan ID siswa saat ini
  if (data.nisn) {
    const conflictNisn = await prisma.student.findFirst({
      where: { nisn: data.nisn, NOT: { id } }
    });
    if (conflictNisn) {
      throw ApiError.conflict('NISN sudah terdaftar pada siswa lain.');
    }
  }

  logger.debug('Updating student record', { id, before: existing, changes: data });
  let student;
  try {
    student = await prisma.$transaction(async (tx) => {
      const updated = await tx.student.update({
        where: { id },
        data,
        include: { schoolClass: true, user: { select: { id: true, username: true } } },
      });

      if (updated.userId && (input.fullName !== undefined || input.phone !== undefined)) {
        await tx.user.update({
          where: { id: updated.userId },
          data: {
            ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
            ...(input.phone !== undefined ? { phone: input.phone || null } : {}),
          },
        });
      }

      return updated;
    });
  } catch (error) {
    logger.error('Student update transaction failed', { id, error: error.message || error });
    throw error;
  }

  logger.debug('Student record updated successfully', { id, after: student });
  await recordAudit({ userId: actorId, action: 'UPDATE', entity: 'Student', entityId: id, req });
  emitStudentChanged('updated', student);
  return student;
}

async function remove(id, actorId, req) {
  const existing = await getById(id);
  const userIdToDelete = existing.userId || existing.user?.id || null;
  const nis = existing.nis;

  await prisma.$transaction(async (tx) => {
    await tx.student.delete({ where: { id } });
    if (userIdToDelete) {
      await tx.refreshToken.deleteMany({ where: { userId: userIdToDelete } }).catch(() => {});
      await tx.deviceToken.deleteMany({ where: { userId: userIdToDelete } }).catch(() => {});
      await tx.notification.deleteMany({ where: { userId: userIdToDelete } }).catch(() => {});
      await tx.user.delete({ where: { id: userIdToDelete } }).catch(() => {});
    } else if (nis) {
      const orphan = await tx.user.findFirst({ where: { username: nis, role: 'SISWA' }, select: { id: true } });
      if (orphan) {
        await tx.refreshToken.deleteMany({ where: { userId: orphan.id } }).catch(() => {});
        await tx.deviceToken.deleteMany({ where: { userId: orphan.id } }).catch(() => {});
        await tx.notification.deleteMany({ where: { userId: orphan.id } }).catch(() => {});
        await tx.user.delete({ where: { id: orphan.id } }).catch(() => {});
      }
    }
  });

  await recordAudit({
    userId: actorId,
    action: 'DELETE',
    entity: 'Student',
    entityId: id,
    metadata: { nis, userIdDeleted: userIdToDelete || null },
    req,
  });
  emitStudentChanged('deleted', existing);
}

async function resetPassword(id, newPassword, actorId, req) {
  const student = await getById(id);
  if (!student.userId) throw ApiError.badRequest('Siswa ini belum memiliki akun');
  const raw = newPassword || env.studentDefaultPassword;
  const hashed = await bcrypt.hash(raw, 10);
  await prisma.user.update({ where: { id: student.userId }, data: { password: hashed } });
  await recordAudit({ userId: actorId, action: 'UPDATE', entity: 'User', entityId: student.userId, metadata: { field: 'password', reset: true }, req });
  return { password: raw };
}

async function toggleAccount(id, isActive, actorId, req) {
  const student = await getById(id);
  if (!student.userId) throw ApiError.badRequest('Siswa ini belum memiliki akun');
  await prisma.user.update({ where: { id: student.userId }, data: { isActive } });
  await recordAudit({ userId: actorId, action: 'UPDATE', entity: 'User', entityId: student.userId, metadata: { isActive }, req });
}

module.exports = { list, getById, create, update, remove, resetPassword, toggleAccount, generateNextNis };