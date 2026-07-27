const { Router } = require('express');
const { z } = require('zod');
const { asyncHandler } = require('../../core/asyncHandler');
const { ok, created } = require('../../core/ApiResponse');
const { validate } = require('../../middlewares/validate.middleware');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const chatbot = require('./chatbot.service');
const admin = require('./chatbot.admin.service');
const workingHours = require('./workingHours.service');
const settingsService = require('../settings/settings.service');
const gemini = require('../../services/gemini.service');
const functionRegistry = require('../../services/functionRegistry');

const router = Router();

const messageSchema = z.object({
  sessionId: z.string().optional(),
  message: z.string().min(1, 'Pesan tidak boleh kosong'),
});

const qaSchema = z.object({
  question: z.string().min(3),
  answer: z.string().min(1),
  keywords: z.string().optional(),
  category: z.string().optional(),
  isActive: z.boolean().optional().default(true),
});

// Document schema and manual document management removed (managed outside UI)

const workingHoursSchema = z.object({
  hours: z.array(
    z.object({
      dayOfWeek: z.coerce.number().int().min(0).max(6),
      isOpen: z.boolean(),
      openTime: z.string().regex(/^\d{2}:\d{2}$/),
      closeTime: z.string().regex(/^\d{2}:\d{2}$/),
    }),
  ),
});

// ---- Chat (available to any authenticated user) ----
router.post('/message', authenticate, validate({ body: messageSchema }), asyncHandler(async (req, res) => {
  const result = await chatbot.handleMessage({ sessionId: req.body.sessionId, message: req.body.message, user: req.user });
  return ok(res, result, 'Balasan chatbot');
}));

router.get('/sessions/:id/messages', authenticate, asyncHandler(async (req, res) => {
  const messages = await chatbot.getSessionMessages(req.params.id);
  return ok(res, messages);
}));

router.get('/status', authenticate, asyncHandler(async (req, res) => {
  const open = await workingHours.isWithinWorkingHours();
  const summary = await workingHours.getSummary();
  const aiConfigured = gemini.isEnabled();
  const sourceOverride = await settingsService.getSetting('chatbot.sourceOverride', 'AUTO');
  const forceAssistant = sourceOverride === 'ASSISTANT';
  const forceAdmin = sourceOverride === 'ADMIN';
  const assistantActive = forceAssistant || (!open && aiConfigured && sourceOverride === 'AUTO');
  const adminActive = forceAdmin || (open && sourceOverride === 'AUTO');
  const answerSource = forceAdmin
    ? 'Admin (Bendahara)'
    : forceAssistant
      ? (aiConfigured ? 'Assistant (AI)' : 'FAQ')
      : (open ? 'Admin (Bendahara)' : (aiConfigured ? 'Assistant (AI)' : 'FAQ'));
  return ok(res, {
    workingHoursOpen: open,
    aiEnabled: aiConfigured,
    assistantActive,
    adminActive,
    answerSource,
    sourceOverride,
    workingHours: summary,
  });
}));

router.patch('/status', authenticate, authorize('BENDAHARA'), validate({ body: z.object({ sourceOverride: z.enum(['AUTO', 'ASSISTANT', 'ADMIN']) }) }), asyncHandler(async (req, res) => {
  const sourceOverride = req.body.sourceOverride;
  await settingsService.setSetting('chatbot.sourceOverride', sourceOverride, 'chatbot', req.user.id, req);
  const open = await workingHours.isWithinWorkingHours();
  const summary = await workingHours.getSummary();
  const aiConfigured = gemini.isEnabled();
  const assistantActive = sourceOverride === 'ASSISTANT' || (!open && aiConfigured && sourceOverride === 'AUTO');
  const adminActive = sourceOverride === 'ADMIN' || (open && sourceOverride === 'AUTO');
  const answerSource = sourceOverride === 'ADMIN'
    ? 'Admin (Bendahara)'
    : sourceOverride === 'ASSISTANT'
      ? (aiConfigured ? 'Assistant (AI)' : 'FAQ')
      : (open ? 'Admin (Bendahara)' : (aiConfigured ? 'Assistant (AI)' : 'FAQ'));
  return ok(res, {
    workingHoursOpen: open,
    aiEnabled: aiConfigured,
    assistantActive,
    adminActive,
    answerSource,
    sourceOverride,
    workingHours: summary,
  }, 'Sumber jawaban diperbarui');
}));

// ---- Treasurer-only management ----
router.use(authenticate, authorize('BENDAHARA'));

const runToolSchema = z.object({ name: z.string().min(1), args: z.record(z.any()).optional(), studentId: z.string().optional() });

router.post('/run-tool', validate({ body: runToolSchema }), asyncHandler(async (req, res) => {
  const actor = req.user;
  const { name, args, studentId } = req.body;
  const context = { studentId: studentId || null, userId: actor.id };
  const result = await functionRegistry.callFunction(name, args || {}, context, actor);
  return ok(res, result, 'Tool executed');
}));

router.get('/tools', asyncHandler(async (req, res) => {
  const tools = functionRegistry.toolDeclarations.filter((t) => t.adminRunnable);
  return ok(res, tools);
}));

// Live chat sessions / human handover
router.get('/sessions', asyncHandler(async (req, res) => ok(res, await chatbot.listSessions(req.query), 'Daftar percakapan')));
router.get('/sessions/:id', asyncHandler(async (req, res) => ok(res, await chatbot.getSessionDetail(req.params.id), 'Detail percakapan')));
router.post('/sessions/:id/reply', asyncHandler(async (req, res) => ok(res, await chatbot.agentReply({ sessionId: req.params.id, message: req.body.message, agent: req.user }), 'Balasan terkirim')));
router.post('/sessions/:id/close', asyncHandler(async (req, res) => ok(res, await chatbot.closeSession(req.params.id), 'Sesi ditutup')));

// Q&A management
router.get('/qa', asyncHandler(async (req, res) => ok(res, await admin.qa.list(req.query))));
router.post('/qa', validate({ body: qaSchema }), asyncHandler(async (req, res) => created(res, await admin.qa.create(req.body, req.user.id, req))));
router.patch('/qa/:id', validate({ body: qaSchema.partial() }), asyncHandler(async (req, res) => ok(res, await admin.qa.update(req.params.id, req.body, req.user.id, req))));
router.delete('/qa/:id', asyncHandler(async (req, res) => { await admin.qa.remove(req.params.id, req.user.id, req); return ok(res, null, 'Dihapus'); }));

// Document (RAG) management endpoints removed: documents are no longer editable via UI

// Working hours
router.get('/working-hours', asyncHandler(async (req, res) => ok(res, await workingHours.list())));
router.put('/working-hours', validate({ body: workingHoursSchema }), asyncHandler(async (req, res) => ok(res, await workingHours.upsertMany(req.body.hours), 'Jam kerja diperbarui')));

module.exports = router;
