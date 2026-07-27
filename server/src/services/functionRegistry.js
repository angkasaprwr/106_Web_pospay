const tools = require('../modules/chatbot/chatbot.tools');
const { logger } = require('../utils/logger');
const { recordAudit } = require('../modules/audit/audit.service');
const crypto = require('crypto');

/**
 * Secure function registry wrapper
 * - Exposes `toolDeclarations` for LLM tool listing
 * - `callFunction(name, args, context, actor)` validates and executes the function
 */
async function callFunction(name, args = {}, context = {}, actor = {}) {
  const actorId = actor?.id || null;
  const studentId = context?.studentId || null;
  logger.info('functionRegistry.call', { name, actorId, studentId });

  const declaration = tools.toolDeclarations.find((t) => t.name === name);
  if (!declaration) return { error: `Fungsi ${name} tidak terdaftar` };
  if (!declaration.adminRunnable) {
    return { error: `Fungsi ${name} tidak dapat dijalankan melalui admin tool runner` };
  }

  const start = Date.now();
  try {
    const result = await tools.executeTool(name, args || {}, context || {});
    const durationMs = Date.now() - start;
    const resultHash = crypto.createHash('sha256').update(JSON.stringify(result || {})).digest('hex');

    logger.info('functionRegistry.call.completed', { name, actorId, studentId, durationMs, resultHash });
    try {
      await recordAudit({
        userId: actorId,
        action: 'CALL_TOOL',
        entity: 'ChatbotTool',
        entityId: null,
        metadata: { name, args, context, durationMs, resultHash, success: true },
        req: actor?.req || null,
      });
    } catch (e) {
      logger.warn('Failed to write function call audit', e.message);
    }
    return { ok: true, result };
  } catch (e) {
    const durationMs = Date.now() - start;
    const errorMessage = e?.message || 'Unknown error';
    logger.error('functionRegistry.call.error', { name, actorId, studentId, durationMs, errorMessage });
    try {
      await recordAudit({
        userId: actorId,
        action: 'CALL_TOOL_ERROR',
        entity: 'ChatbotTool',
        entityId: null,
        metadata: { name, args, context, durationMs, error: errorMessage, success: false },
        req: actor?.req || null,
      });
    } catch (ie) {
      logger.warn('Failed to write function call error audit', ie.message);
    }
    return { error: errorMessage };
  }
}

module.exports = { callFunction, toolDeclarations: tools.toolDeclarations };
