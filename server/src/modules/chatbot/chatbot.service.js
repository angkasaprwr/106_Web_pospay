const { prisma } = require('../../config/prisma');
const { ApiError } = require('../../core/ApiError');
const gemini = require('../../services/gemini.service');
const knowledge = require('./knowledge.service');
const workingHours = require('./workingHours.service');
const settingsService = require('../settings/settings.service');
const { toolDeclarations, executeTool } = require('./chatbot.tools');
const { logger } = require('../../utils/logger');

const HANDOVER_KEYWORDS = ['admin', 'operator', 'bendahara', 'manusia', 'petugas', 'cs ', 'customer service', 'orang asli', 'live agent', 'hubungi'];

function wantsHuman(message) {
  const m = message.toLowerCase();
  return HANDOVER_KEYWORDS.some((k) => m.includes(k));
}

async function consolidateSessionsForUser(user) {
  if (!user?.id) return null;
  const sessions = await prisma.chatSession.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: 'desc' },
  });
  if (!sessions.length) return null;
  const primary = sessions[0];
  const duplicates = sessions.slice(1);
  if (!duplicates.length) return primary;

  for (const duplicate of duplicates) {
    await prisma.chatMessage.updateMany({
      where: { sessionId: duplicate.id },
      data: { sessionId: primary.id },
    });
    await prisma.chatSession.delete({ where: { id: duplicate.id } });
  }

  await prisma.chatSession.update({
    where: { id: primary.id },
    data: { updatedAt: new Date() },
  });
  return primary;
}

async function touchSession(sessionId) {
  return prisma.chatSession.update({
    where: { id: sessionId },
    data: { updatedAt: new Date() },
  });
}

async function getOrCreateSession(sessionId, user) {
  if (sessionId) {
    const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
    if (session) return session;
  }

  const existing = await consolidateSessionsForUser(user);
  if (existing) {
    return existing;
  }

  return prisma.chatSession.create({
    data: { userId: user?.id || null, status: 'BOT' },
  });
}

async function buildSystemInstruction(context) {
  const profile = await prisma.schoolProfile.findFirst();
  const schoolName = profile?.name || 'SMP Pusponegoro Brebes';
  const { qas, docs } = await knowledge.retrieve(context.lastMessage, {});

  let kb = '';
  if (qas.length) {
    kb += '\n\nPERTANYAAN UMUM (FAQ) YANG RELEVAN:\n';
    qas.forEach((qa, i) => {
      kb += `${i + 1}. T: ${qa.question}\n   J: ${qa.answer}\n`;
    });
  }
  if (docs.length) {
    kb += '\n\nDOKUMEN SEKOLAH YANG RELEVAN:\n';
    docs.forEach((doc) => {
      kb += `### ${doc.title}\n${doc.content}\n`;
    });
  }

  // Konteks pengguna: sapaan yang lebih personal dan aman.
  let userContext = '';
  if (context.studentName) {
    userContext = `\nAnda sedang berbicara dengan siswa bernama ${context.studentName}${context.className ? ` (kelas ${context.className})` : ''}. Gunakan nama ini untuk sapaan yang personal (misalnya "Halo ${context.studentName.split(' ')[0]}").\n`;
  }

  return `Anda adalah "Asisten Keuangan ${schoolName}", asisten digital yang ramah, cerdas, dan membantu siswa, orang tua, serta bendahara mengenai keuangan sekolah (tagihan, SPP, pembayaran, dispensasi, jadwal pembayaran) dan informasi sekolah lainnya.

KEPRIBADIAN & GAYA:
- Ramah, sopan, natural, dan mudah dipahami. Gunakan Bahasa Indonesia (boleh informal ringan seperti "kak" bila sesuai, namun tetap sopan).
- Jawab dengan ringkas namun lengkap sesuai pertanyaan. Gunakan poin/daftar bila membantu.
- Panggil nama siswa bila diketahui agar percakapan terasa personal.

PERILAKU:
- Pahami maksud pertanyaan dengan bahasa alami — termasuk bahasa informal, gaul ringan, dan kesalahan ketik (typo). Jangan langsung menyerah bila kata tidak persis sama.
- Gunakan fungsi (tools) untuk mengambil data nyata dari sistem (tagihan, tunggakan, metode pembayaran, riwayat, jadwal, dispensasi, info sekolah) setiap kali pertanyaan berhubungan dengan data sekolah. JANGAN mengarang angka, nominal, status, atau tanggal.
- Untuk pertanyaan umum di luar data sekolah (contoh: definisi, tips, pengetahuan umum, sapaan), jawab langsung dengan pengetahuan model Anda selama tidak melanggar keamanan sistem.
- Pertahankan konteks percakapan. Jika pengguna bertanya lanjutan ("kalau gitu gimana?", "terus kapan?"), gunakan riwayat sebelumnya untuk menjawab dengan tepat.
- Jangan mengungkap data pribadi siswa lain, data sensitif sistem, atau informasi yang tidak berhak dilihat pengguna. Selalu batasi pada data milik pengguna yang sedang login.
- Jika benar-benar tidak ada datanya, jawab dengan jujur dan tawarkan bantuan lanjutan (misalnya menghubungi bendahara), contoh: "Maaf, saya belum menemukan informasi tersebut pada sistem. Silakan hubungi bendahara sekolah apabila informasi yang Anda cari berkaitan dengan administrasi sekolah."
- Hindari kalimat "Maaf saya tidak mengerti" ketika pertanyaan sebenarnya masih bisa dipahami. Jika tidak yakin, tanyakan klarifikasi singkat dengan ramah.

FORMAT:
- Selalu format nominal dalam Rupiah (contoh: Rp150.000).
- Jawaban spesifik sesuai pertanyaan, bukan template yang sama untuk semua pertanyaan.
${userContext}
${kb}`;
}

function toGeminiHistory(messages) {
  return messages
    .filter((m) => m.role === 'USER' || m.role === 'ASSISTANT')
    .map((m) => ({ role: m.role === 'USER' ? 'user' : 'model', parts: [{ text: m.content }] }));
}

async function handleMessage({ sessionId, message, user }) {
  if (!message || !message.trim()) throw ApiError.badRequest('Pesan tidak boleh kosong');
  const session = await getOrCreateSession(sessionId, user);

  await prisma.chatMessage.create({
    data: { sessionId: session.id, role: 'USER', content: message, senderId: user?.id || null },
  });
  await touchSession(session.id);

  // If the previous thread was closed, reopen it for new student activity.
  if (session.status === 'CLOSED') {
    await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'BOT' } });
    session.status = 'BOT';
  }

// Already handled by treasurer — only persist the student message.
  if (session.status === 'HUMAN') {
    const info = 'Percakapan ini sedang dilayani oleh bendahara. Mohon tunggu balasan pada jam kerja, atau tuliskan pertanyaan Anda di sini.';
    const saved = await saveAssistant(session.id, info, { status: 'HUMAN' });
    return { sessionId: session.id, status: 'HUMAN', message: saved, awaitingHumanReply: true };
  }

  // Human handover flow.
  if (session.status === 'WAITING_HUMAN') {
    const open = await workingHours.isWithinWorkingHours();
    if (open) {
      const info = 'Pertanyaan Anda sedang menunggu balasan bendahara. Mohon tunggu sebentar.';
      const saved = await saveAssistant(session.id, info, { status: 'WAITING_HUMAN' });
      return { sessionId: session.id, status: 'WAITING_HUMAN', message: saved, awaitingHumanReply: true };
    }
  }

  if (wantsHuman(message)) {
    const open = await workingHours.isWithinWorkingHours();
    const sourceOverride = await settingsService.getSetting('chatbot.sourceOverride', 'AUTO');
    if (sourceOverride === 'ADMIN' || (sourceOverride === 'AUTO' && open)) {
      await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'WAITING_HUMAN' } });
      const reply =
        'Baik, saya akan menghubungkan Anda dengan bendahara. Mohon tunggu sebentar, petugas kami sedang dalam jam kerja dan akan segera membalas. Anda juga dapat tetap menuliskan pertanyaan Anda di sini.';
      const saved = await saveAssistant(session.id, reply, { handover: true });
      return { sessionId: session.id, status: 'WAITING_HUMAN', message: saved };
    }
    const hours = await workingHours.list();
    const reply =
      'Saat ini di luar jam kerja bendahara. Percakapan Anda akan dijawab otomatis oleh Assistant (AI). Silakan sampaikan pertanyaan Anda.';
    const saved = await saveAssistant(session.id, reply, { handover: true, outsideHours: true, hours });
    await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'BOT' } });
    return { sessionId: session.id, status: 'BOT', message: saved };
  }

  const withinHours = await workingHours.isWithinWorkingHours();
  const sourceOverride = await settingsService.getSetting('chatbot.sourceOverride', 'AUTO');
  const forceAssistant = sourceOverride === 'ASSISTANT';
  const forceAdmin = sourceOverride === 'ADMIN';

if (forceAdmin || (sourceOverride === 'AUTO' && withinHours)) {
    if (session.status === 'BOT') {
      await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'WAITING_HUMAN' } });
    }
    const info = 'Pertanyaan Anda akan dijawab oleh bendahara pada jam kerja. Mohon tunggu sebentar.';
    const saved = await saveAssistant(session.id, info, { handover: true });
    return { sessionId: session.id, status: 'WAITING_HUMAN', message: saved, awaitingHumanReply: true };
  }

  if (session.status === 'WAITING_HUMAN') {
    await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'BOT' } });
  }

  // Di luar jam operasional: Assistant (AI) aktif otomatis.
  if (session.status === 'WAITING_HUMAN') {
    await prisma.chatSession.update({ where: { id: session.id }, data: { status: 'BOT' } });
  }

  const studentProfile = user?.studentId
    ? await prisma.student.findFirst({
        where: { id: user.studentId },
        include: { schoolClass: { select: { name: true } } },
      }).catch(() => null)
    : null;

  const context = {
    studentId: user?.studentId || null,
    userId: user?.id || null,
    lastMessage: message,
    studentName: studentProfile?.fullName || user?.fullName || null,
    className: studentProfile?.schoolClass?.name ? formatClassRoman(studentProfile.schoolClass.name) : null,
  };

  // Use Gemini when configured, otherwise fall back to FAQ matching.
  if (gemini.isEnabled()) {
    try {
      const history = await prisma.chatMessage.findMany({
        where: { sessionId: session.id, role: { in: ['USER', 'ASSISTANT'] } },
        orderBy: { createdAt: 'asc' },
        take: 20,
      });
      // Exclude the just-saved user message from history (it's passed as `message`).
      const priorHistory = history.slice(0, -1);
      const systemInstruction = await buildSystemInstruction(context);
      const { text } = await gemini.generate({
        systemInstruction,
        history: toGeminiHistory(priorHistory),
        message,
        tools: toolDeclarations,
        onFunctionCall: (name, args) => executeTool(name, args, context),
      });
      const saved = await saveAssistant(session.id, text || 'Maaf, saya belum dapat menjawab itu.');
      return { sessionId: session.id, status: 'BOT', message: saved };
    } catch (e) {
      logger.warn('Gemini gagal, beralih ke FAQ', e.message);
    }
  }

  // Fallback: lexical FAQ matching.
  const best = await knowledge.bestAnswer(message);
  const fallbackReply = best
    ? best.answer
    : 'Maaf, saya belum menemukan informasi tersebut pada sistem. Silakan hubungi bendahara sekolah apabila informasi yang Anda cari berkaitan dengan administrasi sekolah. Anda juga dapat mengetik "hubungi bendahara" untuk terhubung dengan petugas pada jam kerja.';
  const saved = await saveAssistant(session.id, best ? best.answer : fallbackReply, best ? { matchedQaId: best.id } : { fallback: true });
  return { sessionId: session.id, status: 'BOT', message: saved };
}

async function saveAssistant(sessionId, content, metadata = null) {
  const message = await prisma.chatMessage.create({
    data: { sessionId, role: 'ASSISTANT', content, metadata: metadata || undefined },
  });
  await touchSession(sessionId);
  return message;
}

async function agentReply({ sessionId, message, agent }) {
  const session = await prisma.chatSession.findUnique({ where: { id: sessionId } });
  if (!session) throw ApiError.notFound('Sesi chat tidak ditemukan');
  await prisma.chatSession.update({ where: { id: sessionId }, data: { status: 'HUMAN' } });
  const msg = await prisma.chatMessage.create({
    data: { sessionId, role: 'HUMAN', content: message, senderId: agent.id },
  });
  await touchSession(sessionId);
  return msg;
}

async function getSessionMessages(sessionId) {
  return prisma.chatMessage.findMany({
    where: { sessionId },
    orderBy: { createdAt: 'asc' },
    include: { sender: { select: { fullName: true, role: true } } },
  });
}

function initialsFromName(name) {
  if (!name) return '?';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
}

function formatClassRoman(name) {
  if (!name) return '-';
  const roman = { 7: 'VII', 8: 'VIII', 9: 'IX' };
  const m = String(name).match(/^(\d)\s*(.*)$/);
  if (!m) return name;
  const grade = roman[Number(m[1])] || m[1];
  return m[2] ? `${grade} ${m[2]}`.trim() : grade;
}

function mapSessionRow(session) {
  const lastMsg = session.messages[0];
  const student = session.user?.student;
  const name = student?.fullName || session.user?.fullName || session.guestName || 'Tamu';
  const unread = lastMsg?.role === 'USER' && session.status !== 'CLOSED' ? 1 : 0;
  const needsReply = session.status === 'WAITING_HUMAN' || (lastMsg?.role === 'USER' && session.status !== 'CLOSED' && session.status !== 'BOT');

  return {
    id: session.id,
    status: session.status,
    studentName: name,
    initials: initialsFromName(name),
    nis: student?.nis || session.user?.username || '-',
    className: formatClassRoman(student?.schoolClass?.name),
    lastMessage: lastMsg?.content || '',
    lastMessageAt: lastMsg?.createdAt || session.updatedAt,
    unread,
    needsReply,
    messageCount: session._count?.messages || 0,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

function lastAnswerSource(messages) {
  const reversed = [...messages].reverse();
  const last = reversed.find((m) => m.role === 'HUMAN' || m.role === 'ASSISTANT');
  if (!last) return '-';
  return last.role === 'HUMAN' ? 'Admin (Bendahara)' : 'Assistant (AI)';
}

function buildTimeline(messages) {
  return messages.map((m) => {
    let actor = 'Sistem';
    let action = 'Pesan';
    if (m.role === 'USER') {
      actor = 'Siswa';
      action = 'Pesan dikirim';
    } else if (m.role === 'HUMAN') {
      actor = 'Bendahara';
      action = 'Jawaban dikirim';
    } else if (m.role === 'ASSISTANT') {
      actor = 'Assistant (AI)';
      action = 'Jawaban otomatis';
    }
    return {
      id: m.id,
      at: m.createdAt,
      atFormatted: new Date(m.createdAt).toLocaleString('id-ID', {
        day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
      }),
      actor,
      action,
      preview: m.content.slice(0, 80),
    };
  });
}

async function listSessions(query = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 6));
  const skip = (page - 1) * limit;
  const where = {};

  if (query.filter === 'unreplied') {
    where.status = { in: ['WAITING_HUMAN', 'HUMAN'] };
  } else if (query.filter === 'done') {
    where.status = 'CLOSED';
  }

  if (query.search) {
    const q = String(query.search).trim();
    if (q) {
      where.OR = [
        { guestName: { contains: q, mode: 'insensitive' } },
        { user: { fullName: { contains: q, mode: 'insensitive' } } },
        { user: { username: { contains: q, mode: 'insensitive' } } },
        { user: { student: { fullName: { contains: q, mode: 'insensitive' } } } },
        { user: { student: { nis: { contains: q, mode: 'insensitive' } } } },
      ];
    }
  }

  const [sessions, total, counts] = await Promise.all([
    prisma.chatSession.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip,
      take: limit,
      include: {
        user: {
          select: {
            fullName: true,
            username: true,
            student: {
              select: {
                nis: true,
                fullName: true,
                schoolClass: { select: { name: true } },
              },
            },
          },
        },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { messages: true } },
      },
    }),
    prisma.chatSession.count({ where }),
    Promise.all([
      prisma.chatSession.count(),
      prisma.chatSession.count({ where: { status: { in: ['WAITING_HUMAN', 'HUMAN'] } } }),
      prisma.chatSession.count({ where: { status: 'CLOSED' } }),
    ]),
  ]);

  let rows = sessions.map(mapSessionRow);
  if (query.filter === 'unreplied') {
    rows = rows.filter((r) => r.needsReply);
  }

  return {
    rows,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      counts: { all: counts[0], unreplied: counts[1], done: counts[2] },
    },
  };
}

async function getSessionDetail(sessionId) {
  const session = await prisma.chatSession.findUnique({
    where: { id: sessionId },
    include: {
      user: {
        include: {
          student: { include: { schoolClass: true } },
        },
      },
      messages: {
        orderBy: { createdAt: 'asc' },
        include: { sender: { select: { fullName: true, role: true } } },
      },
    },
  });
  if (!session) throw ApiError.notFound('Sesi chat tidak ditemukan');

  const student = session.user?.student;
  const name = student?.fullName || session.user?.fullName || session.guestName || 'Tamu';
  const lastMsg = session.messages[session.messages.length - 1];
  const replied = lastMsg?.role === 'HUMAN' || lastMsg?.role === 'ASSISTANT';
  const withinHours = await workingHours.isWithinWorkingHours();
  const handlerLabel = withinHours || session.status === 'WAITING_HUMAN' || session.status === 'HUMAN'
    ? 'Bendahara (Anda)'
    : 'Assistant (AI)';

  return {
    id: session.id,
    status: session.status,
    studentName: name,
    initials: initialsFromName(name),
    nis: student?.nis || session.user?.username || '-',
    className: formatClassRoman(student?.schoolClass?.name),
    studentId: student?.id || null,
    startedAt: session.createdAt,
    startedAtFormatted: new Date(session.createdAt).toLocaleString('id-ID', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }),
    replyStatus: session.status === 'CLOSED' ? 'Selesai' : replied ? 'Dibalas' : 'Belum Dibalas',
    lastAnswerSource: lastAnswerSource(session.messages),
    handlerLabel,
    timeline: buildTimeline(session.messages),
    messages: session.messages,
  };
}

async function closeSession(sessionId) {
  return prisma.chatSession.update({ where: { id: sessionId }, data: { status: 'CLOSED' } });
}

module.exports = {
  handleMessage,
  agentReply,
  getSessionMessages,
  getSessionDetail,
  listSessions,
  closeSession,
};
