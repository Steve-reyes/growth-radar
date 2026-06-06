// JSON-based storage for Growth Radar MVP
// No native dependencies needed — pure JS

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || join(__dirname, '..', 'data');
if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = join(DATA_DIR, 'growth-radar.json');

const DEFAULT_DB = {
  leads: [],
  permits: [],
  territories: [
    { id: 1, city: 'Vancouver', province: 'BC', radius_km: 10, active: true, created_at: new Date().toISOString() }
  ],
  scans: [],
  _nextId: { leads: 1, permits: 1, territories: 2, scans: 1 }
};

function load() {
  try {
    if (existsSync(DB_PATH)) {
      return JSON.parse(readFileSync(DB_PATH, 'utf-8'));
    }
  } catch (e) { /* ignore */ }
  return JSON.parse(JSON.stringify(DEFAULT_DB));
}

function save(db) {
  writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

// ========== Leads ==========

export function getLeads(filters = {}) {
  const db = load();
  let results = [...db.leads];

  if (filters.city) results = results.filter(l => (l.city || '').toLowerCase().includes(filters.city.toLowerCase()));
  if (filters.hvac_load) results = results.filter(l => l.hvac_load === filters.hvac_load);
  if (filters.score_min) results = results.filter(l => (l.score || 0) >= parseInt(filters.score_min));
  if (filters.score_max) results = results.filter(l => (l.score || 0) <= parseInt(filters.score_max));
  if (filters.source) results = results.filter(l => l.source === filters.source);

  results.sort((a, b) => (b.score || 0) - (a.score || 0));
  const limit = parseInt(filters.limit || 50);
  const offset = parseInt(filters.offset || 0);

  return { leads: results.slice(offset, offset + limit), total: db.leads.length, limit, offset };
}

export function getLead(id) {
  return load().leads.find(l => l.id === id) || null;
}

export function upsertLead(lead) {
  const db = load();
  const existing = db.leads.find(l => l.source_id === lead.source_id && l.source === lead.source);
  if (existing) {
    Object.assign(existing, lead, { id: existing.id, last_updated: new Date().toISOString() });
    save(db);
    return { changes: 0, id: existing.id };
  }
  lead.id = db._nextId.leads++;
  lead.first_seen = new Date().toISOString();
  lead.last_updated = new Date().toISOString();
  db.leads.push(lead);
  save(db);
  return { changes: 1, id: lead.id };
}

export function updateLead(id, fields) {
  const db = load();
  const lead = db.leads.find(l => l.id === id);
  if (!lead) return false;
  Object.assign(lead, fields, { last_updated: new Date().toISOString() });
  save(db);
  return true;
}

// ========== Permits ==========

export function getPermits(filters = {}) {
  const db = load();
  let results = [...db.permits];
  if (filters.area) results = results.filter(p => (p.geo_local_area || '').toLowerCase().includes(filters.area.toLowerCase()));
  if (filters.hvac_load) results = results.filter(p => p.hvac_load === filters.hvac_load);
  results.sort((a, b) => (b.score || 0) - (a.score || 0));
  const limit = parseInt(filters.limit || 50);
  const offset = parseInt(filters.offset || 0);
  return { permits: results.slice(offset, offset + limit), limit, offset };
}

export function addPermit(permit) {
  const db = load();
  const existing = db.permits.find(p => p.permit_number === permit.permit_number);
  if (existing) return { changes: 0, id: existing.id };
  permit.id = db._nextId.permits++;
  permit.first_seen = new Date().toISOString();
  db.permits.push(permit);
  save(db);
  return { changes: 1, id: permit.id };
}

// ========== Territories ==========

export function getTerritories() {
  return load().territories.filter(t => t.active);
}

export function addTerritory(city, province = 'BC', radius_km = 10) {
  const db = load();
  const t = { id: db._nextId.territories++, city, province, radius_km, active: true, created_at: new Date().toISOString() };
  db.territories.push(t);
  save(db);
  return t;
}

export function removeTerritory(id) {
  const db = load();
  const t = db.territories.find(t => t.id === parseInt(id));
  if (t) { t.active = false; save(db); return true; }
  return false;
}

// ========== Scans ==========

export function startScan(source) {
  const db = load();
  const scan = { id: db._nextId.scans++, source, status: 'running', items_found: 0, items_new: 0, started_at: new Date().toISOString(), finished_at: null };
  db.scans.push(scan);
  save(db);
  return scan;
}

export function finishScan(id, found, newItems) {
  const db = load();
  const scan = db.scans.find(s => s.id === id);
  if (scan) { scan.status = 'done'; scan.items_found = found; scan.items_new = newItems; scan.finished_at = new Date().toISOString(); save(db); }
}

export function getScans(limit = 20) {
  return load().scans.reverse().slice(0, limit);
}

// ========== Stats ==========

export function getStats() {
  const db = load();
  const leadCount = db.leads.length;
  return {
    totalLeads: leadCount,
    highLoadLeads: db.leads.filter(l => l.hvac_load === 'high').length,
    hotLeads: db.leads.filter(l => (l.score || 0) >= 70).length,
    newThisWeek: db.leads.filter(l => l.first_seen && (Date.now() - new Date(l.first_seen).getTime()) < 7 * 86400000).length,
    totalPermits: db.permits.length,
    recentPermits: db.permits.filter(p => p.issue_date && (Date.now() - new Date(p.issue_date).getTime()) < 30 * 86400000).length,
    lastScan: db.scans.length > 0 ? db.scans[db.scans.length - 1] : null,
    topTerritories: Object.entries(
      db.leads.reduce((acc, l) => { const c = l.city || 'Unknown'; acc[c] = (acc[c] || 0) + 1; return acc; }, {})
    ).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([city, leads]) => ({ city, leads })),
  };
}
