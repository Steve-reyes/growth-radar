import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { getLeads, getLead, getPermits, getTerritories, addTerritory, removeTerritory, getScans, getStats } from './db.js';
import { scanAll } from './ingestion.js';
import { generateOutreach, batchGenerateOutreach } from './hermes.js';
import { calculateScore, formatScore } from './scoring.js';
import cron from 'node-cron';
import { enrichLeads, enrichSingleLead } from './enrichment.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'frontend', 'dist')));

// ===== API =====

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', version: '1.0.0', name: 'Growth Radar' });
});

app.get('/api/stats', (req, res) => {
  res.json(getStats());
});

app.get('/api/leads', (req, res) => {
  res.json(getLeads(req.query));
});

app.get('/api/leads/:id', (req, res) => {
  const lead = getLead(parseInt(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Not found' });
  res.json({ lead });
});

app.post('/api/leads/:id/outreach', async (req, res) => {
  const lead = getLead(parseInt(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Not found' });
  try {
    const draft = await generateOutreach(lead);
    res.json({ id: lead.id, draft });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/outreach/batch', async (req, res) => {
  const { limit = 20 } = req.body || {};
  const { leads } = getLeads({ limit, score_min: 40 });
  const noDraft = leads.filter(l => !l.outreach_draft);
  const results = await batchGenerateOutreach(noDraft);
  res.json({ generated: results.filter(r => r.status === 'ok').length, results });
});

app.get('/api/permits', (req, res) => {
  res.json(getPermits(req.query));
});

app.get('/api/territories', (req, res) => {
  res.json({ territories: getTerritories() });
});

app.post('/api/territories', (req, res) => {
  const { city, province = 'BC', radius_km = 10 } = req.body;
  if (!city) return res.status(400).json({ error: 'city required' });
  res.json(addTerritory(city, province, radius_km));
});

app.delete('/api/territories/:id', (req, res) => {
  removeTerritory(req.params.id);
  res.json({ ok: true });
});

app.post('/api/scan', (req, res) => {
  res.json({ status: 'started', message: 'Scan running in background' });
  scanAll().catch(e => console.error('Scan error:', e));
});

app.get('/api/scans', (req, res) => {
  res.json({ scans: getScans() });
});

// ===== Enrichment =====

app.get('/api/enrich/needs', (req, res) => {
  const { leads } = getLeads({ limit: 100, score_min: 40 });
  const needs = leads.filter(l => !l.phone && !l.email && !l.website && !l.linkedin_profiles && !l.linkedin_company && !l.enrichment_tried);
  const enriched = leads.filter(l => l.phone || l.email || l.website || l.linkedin_profiles || l.linkedin_company);
  res.json({ total: needs.length, enriched: enriched.length, leads: needs.slice(0, parseInt(req.query.limit || 50)) });
});

app.get('/api/enrich/results', (req, res) => {
  const { leads } = getLeads({ limit: 200 });
  const permits = getPermits({ limit: 200 }).permits;
  const enriched = leads.filter(l => l.phone || l.email || l.website || l.linkedin_profiles || l.linkedin_company).sort((a, b) => b.score - a.score);
  
  // Join permit data for building_permit source leads
  const enrichedWithPermits = enriched.map(l => {
    if (l.source === 'building_permit') {
      const p = permits.find(pp => pp.permit_number === l.source_id);
      if (p) {
        return { ...l, geo_local_area: p.geo_local_area, issue_date: p.issue_date, type_of_work: p.type_of_work, property_use: p.property_use, project_value: p.project_value };
      }
    }
    // For business_licence, infer from business_subtype
    if (l.source === 'business_licence') {
      return { ...l, property_use: l.business_type, type_of_work: l.business_subtype };
    }
    return l;
  });
  
  res.json({ total: enrichedWithPermits.length, leads: enrichedWithPermits.slice(0, parseInt(req.query.limit || 50)) });
});

let enrichAbortController = null;

app.post('/api/enrich/run', async (req, res) => {
  if (enrichAbortController) {
    enrichAbortController.abort();
  }
  enrichAbortController = new AbortController();
  res.json({ status: 'started', message: 'Enrichment running in background' });
  const result = await enrichLeads(parseInt(req.body?.limit || 10), enrichAbortController.signal);
  enrichAbortController = null;
  console.log(`[Enrich] Done: ${result.enriched} enriched, ${result.failed} failed${result.aborted ? ' (aborted)' : ''}`);
});

app.post('/api/enrich/stop', (req, res) => {
  if (enrichAbortController) {
    enrichAbortController.abort();
    res.json({ status: 'stopping', message: 'Enrichment stop requested' });
  } else {
    res.json({ status: 'idle', message: 'No enrichment running' });
  }
});

app.get('/api/enrich/running', (req, res) => {
  res.json({ running: enrichAbortController !== null });
});

app.post('/api/enrich/lead/:id', async (req, res) => {
  const lead = getLead(parseInt(req.params.id));
  if (!lead) return res.status(404).json({ error: 'Not found' });
  const result = await enrichSingleLead(lead);
  res.json({ id: lead.id, ...result });
});

// ===== CSV Export =====
app.get('/api/leads/export', (req, res) => {
  const { leads } = getLeads({ ...req.query, limit: 10000 });
  const headers = 'Business Name,Type,HVAC Load,Score,Status,City,Address,Phone,Email,Website,Outreach Draft,Source,First Seen\n';
  const rows = leads.map(l => {
    const esc = s => `"${(s || '').replace(/"/g, '""')}"`;
    return [esc(l.business_name), esc(l.business_type), esc(l.hvac_load), l.score || 0, esc(l.status), esc(l.city), esc(l.address), esc(l.phone), esc(l.email), esc(l.website), esc(l.outreach_draft), esc(l.source), esc(l.first_seen)].join(',') + '\n';
  }).join('');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="growth-radar-leads.csv"');
  res.send(headers + rows);
});

// Daily brief endpoint
app.get('/api/brief', (req, res) => {
  const stats = getStats();
  const { leads: hot } = getLeads({ score_min: 70, limit: 10 });
  const { leads: high } = getLeads({ hvac_load: 'high', limit: 10 });
  const { permits: recent } = getPermits({ limit: 10 });
  res.json({ date: new Date().toISOString().split('T')[0], stats, hotLeads: hot, highLoadLeads: high, recentPermits: recent });
});

app.post('/api/classify', (req, res) => {
  const { business_type, property_use } = req.body;
  const { score, hvac_load, hvac_reason } = calculateScore({ business_type, property_use, first_seen: new Date().toISOString(), status: 'Issued' });
  res.json({ hvac_load, hvac_reason, score, label: formatScore(score) });
});

// ===== Imported Leads (LeadScraper) =====

import { addImport, getImports, getImport } from './imported-leads-db.js';

// List all import batches (without lead data for speed)
app.get('/api/imports', (req, res) => {
  const list = getImports();
  res.json({ imports: list });
});

// Get one import batch with its leads
app.get('/api/imports/:id', (req, res) => {
  const batch = getImport(req.params.id);
  if (!batch) return res.status(404).json({ error: 'Import not found' });
  res.json({ batch });
});

// Import from lead-scraper
app.post('/api/import/run', async (req, res) => {
  try {
    const sourceUrl = req.body?.sourceUrl || 'http://localhost:4002/api/enriched-groups';
    const resp = await fetch(sourceUrl);
    if (!resp.ok) throw new Error(`Fetch failed: ${resp.status}`);
    const data = await resp.json();
    const groups = data.groups || [];
    if (!groups.length) return res.json({ imported: 0, message: 'No groups found' });

    const results = [];
    for (const group of groups) {
      const batch = addImport(sourceUrl, group.listName, group.leads);
      results.push({ id: batch.id, listName: group.listName, count: group.leads.length });
    }

    res.json({ imported: results.length, totalLeads: results.reduce((s, r) => s + r.count, 0), results });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ===== START =====

app.listen(PORT, () => {
  console.log(`📡 Growth Radar running on http://localhost:${PORT}`);
  const stats = getStats();
  console.log(`  DB: ${stats.totalLeads} leads, ${stats.totalPermits} permits, ${stats.topTerritories.length} territories`);

  // Auto-scan if DB is empty
  if (stats.totalLeads === 0) {
    console.log('  Empty DB. Starting initial scan...');
    scanAll().catch(e => console.error('Initial scan error:', e));
  }

  // Daily scan cron: 8am Madrid time
  cron.schedule('0 6 * * *', () => { // 6 UTC = 8 Madrid
    console.log('[Cron] Daily scan starting...');
    scanAll().catch(e => console.error('Daily scan error:', e));
  });
  console.log('  Daily scan scheduled: 08:00 Madrid');
});
