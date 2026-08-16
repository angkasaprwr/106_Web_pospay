const { prisma } = require('../../config/prisma');
const { embedText } = require('../../services/embedding.service');
const gemini = require('../../services/gemini.service');

const STOPWORDS = new Set([
  'yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'saya', 'apa', 'bagaimana', 'cara', 'kapan',
  'berapa', 'adalah', 'ini', 'itu', 'dengan', 'pada', 'atau', 'the', 'a', 'is', 'how', 'what',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function scoreText(queryTokens, text) {
  const haystack = String(text || '').toLowerCase();
  let score = 0;
  queryTokens.forEach((t) => {
    if (haystack.includes(t)) score += 1;
  });
  return score;
}

function chunkText(content, chunkSize = 800, overlap = 150) {
  const text = String(content || '');
  const chunks = [];
  for (let start = 0; start < text.length; start += chunkSize - overlap) {
    const end = Math.min(text.length, start + chunkSize);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
  }
  return chunks;
}

function cosineSimilarity(a = [], b = []) {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function embedItems(items, extractor) {
  const promises = items.map(async (item) => {
    const text = extractor(item);
    const vector = await embedText(text);
    return { item, vector };
  });
  return Promise.all(promises);
}

async function retrieve(query, { qaLimit = 4, docLimit = 3 } = {}) {
  const [qas, docs] = await Promise.all([
    prisma.chatbotQA.findMany({ where: { isActive: true } }),
    prisma.chatbotDocument.findMany({ where: { isActive: true } }),
  ]);

  const queryTokens = tokenize(query);
  const lexicalQa = qas
    .map((qa) => ({ qa, score: scoreText(queryTokens, `${qa.question} ${qa.keywords || ''} ${qa.answer}`) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(qaLimit, 8));

  const lexicalDocs = docs
    .map((doc) => ({ doc, score: scoreText(queryTokens, `${doc.title} ${doc.content}`) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(docLimit, 6));

  if (gemini.isEnabled()) {
    try {
      const queryVector = await embedText(query);
      if (queryVector.length) {
        const qaCandidates = await embedItems(lexicalQa.length ? lexicalQa.map((r) => r.qa) : qas, (qa) => `${qa.question} ${qa.answer}`);
        const docCandidates = [];
        const docChunks = [];
        (lexicalDocs.length ? lexicalDocs.map((r) => r.doc) : docs).forEach((doc) => {
          chunkText(doc.content).forEach((chunk, index) => {
            docChunks.push({ doc, chunk, index });
          });
        });
        const chunkVectors = await embedItems(docChunks, (chunk) => `${chunk.doc.title}\n${chunk.chunk}`);

        const rankedQa = qaCandidates
          .map(({ item: qa, vector }) => ({ qa, score: cosineSimilarity(queryVector, vector) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, qaLimit)
          .map((r) => r.qa);

        const rankedDocs = chunkVectors
          .map(({ item: chunk, vector }) => ({ chunk, score: cosineSimilarity(queryVector, vector) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, docLimit)
          .map((r) => ({
            id: r.chunk.doc.id,
            title: r.chunk.doc.title,
            source: r.chunk.doc.source,
            content: r.chunk.chunk.slice(0, 1200),
            score: r.score,
          }));

        return { qas: rankedQa, docs: rankedDocs };
      }
    } catch (e) {
      // Fall back to lexical retrieval on embed failure.
    }
  }

  const rankedQa = lexicalQa.slice(0, qaLimit).map((r) => r.qa);
  const rankedDocs = lexicalDocs.slice(0, docLimit).map((r) => ({ ...r.doc, content: r.doc.content.slice(0, 1200) }));
  return { qas: rankedQa, docs: rankedDocs };
}

/** Levenshtein distance (ringan) untuk toleransi typo pada kata pendek. */
function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/** Cek apakah dua token "mirip" (termasuk typo ringan) — untuk kata pendek cukup jika ≤ 1 edit. */
function tokensSimilar(a, b) {
  if (a === b) return true;
  if (a.length <= 3 || b.length <= 3) return false;
  const dist = levenshtein(a, b);
  return dist <= Math.max(1, Math.floor(Math.max(a.length, b.length) / 4));
}

/**
 * Best single Q&A answer for fallback mode (no LLM).
 * - Mencocokkan dengan token yang sama (lexical) + toleransi typo ringan.
 * - Mempertimbangkan proporsi kata yang cocok agar jawaban relevan.
 */
async function bestAnswer(query) {
  const tokens = tokenize(query);
  if (!tokens.length) return null;
  const qas = await prisma.chatbotQA.findMany({ where: { isActive: true } });
  let best = null;
  let bestScore = 0;
  qas.forEach((qa) => {
    const haystack = tokenize(`${qa.question} ${qa.keywords || ''}`);
    let score = 0;
    tokens.forEach((t) => {
      if (haystack.some((h) => h === t || tokensSimilar(t, h))) score += 1;
    });
    // Bobot proporsi: makin banyak kata pertanyaan yang tercocok, makin relevan.
    const proportion = score / tokens.length;
    const combined = proportion * 2 + score;
    if (combined > bestScore) {
      best = qa;
      bestScore = combined;
    }
  });
  return bestScore > 0 ? best : null;
}

module.exports = { retrieve, bestAnswer, tokenize };
