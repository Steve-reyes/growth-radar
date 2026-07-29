import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'imported-leads.json');

function ensureFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) fs.writeFileSync(DB_PATH, JSON.stringify({ imports: [] }));
}

function readDB() {
  ensureFile();
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
}

function writeDB(data) {
  ensureFile();
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

export function addImport(sourceUrl, listName, leads) {
  const db = readDB();
  const batch = {
    id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    imported_at: new Date().toISOString(),
    source: sourceUrl,
    list_name: listName || 'unknown',
    count: leads.length,
    leads,
  };
  db.imports.unshift(batch);
  writeDB(db);
  return batch;
}

export function getImports() {
  const db = readDB();
  return db.imports.map(({ leads, ...rest }) => ({ ...rest, count: leads.length }));
}

export function getImport(id) {
  const db = readDB();
  const batch = db.imports.find(i => i.id === id);
  return batch || null;
}

export function deleteImport(id) {
  const db = readDB();
  db.imports = db.imports.filter(i => i.id !== id);
  writeDB(db);
}
