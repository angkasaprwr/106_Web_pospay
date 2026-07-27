const chokidar = require('chokidar');
const path = require('path');
const fs = require('fs');

/**
 * Minimal RAG indexer skeleton.
 * - `startWatcher(rootPaths)` watches paths and triggers reindex for changed files.
 * - `reindexAll(paths)` is a simple full reindex stub.
 */
async function processFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    // TODO: chunk + embed + store in vector DB
    return { path: filePath, snippet: content.slice(0, 400) };
  } catch (e) {
    return null;
  }
}

function startWatcher(rootPaths = ['server', 'apps']) {
  const watcher = chokidar.watch(rootPaths.map((p) => path.resolve(p)), { ignored: /node_modules/, persistent: true });
  watcher.on('add', (p) => processFile(p));
  watcher.on('change', (p) => processFile(p));
  return watcher;
}

async function reindexAll(paths = ['server', 'apps']) {
  const results = [];
  for (const root of paths) {
    const abs = path.resolve(root);
    const files = walkSync(abs);
    for (const f of files) {
      const r = await processFile(f);
      if (r) results.push(r);
    }
  }
  return results;
}

function walkSync(dir, filelist = []) {
  if (!fs.existsSync(dir)) return filelist;
  const files = fs.readdirSync(dir);
  files.forEach((file) => {
    const filepath = path.join(dir, file);
    if (fs.statSync(filepath).isDirectory()) filelist = walkSync(filepath, filelist);
    else filelist.push(filepath);
  });
  return filelist;
}

module.exports = { startWatcher, reindexAll, processFile };
