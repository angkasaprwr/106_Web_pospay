const gemini = require('./gemini.service');

async function embedText(text) {
  if (!text) return [];
  if (!gemini.isEnabled()) return [];

  try {
    return await gemini.embedText(text);
  } catch (e) {
    return [];
  }
}

module.exports = { embedText };
