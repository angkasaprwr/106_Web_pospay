const gemini = require('./gemini.service');
const { logger } = require('../utils/logger') || console;

/**
 * Lightweight wrapper around Gemini generate to centralize function-calling behavior
 * and basic telemetry (function calls executed, errors, timing).
 */
async function generateWithTools({ systemInstruction, history = [], message, tools = [], onFunctionCall = null }) {
  const start = Date.now();
  try {
    const res = await gemini.generate({ systemInstruction, history, message, tools, onFunctionCall });
    const durationMs = Date.now() - start;
    (logger && logger.info) ? logger.info('AI.generateWithTools', { durationMs, functions: res.functionCalls || [] }) : null;
    return { text: res.text, functionCalls: res.functionCalls || [] };
  } catch (e) {
    (logger && logger.error) ? logger.error('AI.generateWithTools error', e.message) : console.error(e);
    throw e;
  }
}

module.exports = { generateWithTools };
