const { env } = require('../config/env');
const { logger } = require('../utils/logger');

let GoogleGenerativeAI = null;
let client = null;

function getClient() {
  if (!env.gemini.apiKey) return null;
  if (client) return client;
  try {
    // eslint-disable-next-line global-require
    ({ GoogleGenerativeAI } = require('@google/generative-ai'));
    client = new GoogleGenerativeAI(env.gemini.apiKey);
    logger.info(`Gemini siap (model: ${env.gemini.model})`);
  } catch (e) {
    logger.warn('Gagal menginisialisasi Gemini', e.message);
    client = null;
  }
  return client;
}

function isEnabled() {
  return !!env.gemini.apiKey && !!getClient();
}

function normalizeTools(tools = []) {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}

function safeTextFromResponse(response) {
  try {
    return response?.text?.() || '';
  } catch (e) {
    return '';
  }
}

function safeFunctionCalls(response) {
  try {
    return response?.functionCalls?.() || [];
  } catch (e) {
    return [];
  }
}

function buildFunctionResponsePart(name, response) {
  return { functionResponse: { name, response } };
}

async function getModel(params = {}) {
  const c = getClient();
  if (!c) throw new Error('Gemini tidak dikonfigurasi');
  return c.getGenerativeModel({ model: env.gemini.model, ...params });
}

async function embedText(text) {
  if (!text) return [];
  const model = await getModel();
  try {
    const result = await model.embedContent(text);
    return result?.embedding?.values || [];
  } catch (e) {
    logger.warn('Gemini embedText gagal', e.message);
    return [];
  }
}

async function generate({ systemInstruction, history = [], message, tools = [], onFunctionCall }) {
  const functionCallingConfig = {
    mode: require('@google/generative-ai').FunctionCallingMode.AUTO,
    allowedFunctionNames: tools.map((tool) => tool.name),
  };

  const model = await getModel({
    tools: normalizeTools(tools),
    toolConfig: { functionCallingConfig },
  });

  const chat = model.startChat({ history, systemInstruction, tools: normalizeTools(tools), toolConfig: { functionCallingConfig } });
  let result = await chat.sendMessage(message);
  const executed = [];

  for (let i = 0; i < 5; i += 1) {
    const calls = safeFunctionCalls(result.response);
    if (!calls.length) break;

    const responses = [];
    for (const call of calls) {
      executed.push(call.name);
      let data = { error: 'Fungsi tidak tersedia' };
      if (typeof onFunctionCall === 'function') {
        try {
          // eslint-disable-next-line no-await-in-loop
          data = await onFunctionCall(call.name, call.args || {});
        } catch (e) {
          data = { error: e.message || 'Internal error' };
        }
      }
      responses.push(buildFunctionResponsePart(call.name, data));
    }

    // eslint-disable-next-line no-await-in-loop
    result = await chat.sendMessage(responses);
  }

  return { text: safeTextFromResponse(result.response), functionCalls: executed };
}

module.exports = { isEnabled, generate, embedText };
