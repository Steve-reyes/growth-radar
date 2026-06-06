// Enrichment engine — finds phone/email/website via FlareSolverr + Google
// Only extracts from organic search result areas

import { getLeads, updateLead } from './db.js';

const FLARESOLVER = 'http://127.0.0.1:8191/v1';

async function searchViaFlare(query) {
  const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en&num=5`;

  const res = await fetch(FLARESOLVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cmd: 'request.get',
      url,
      maxTimeout: 20000,
      session: 'growth-radar-enrich',
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`FlareSolverr ${res.status}: ${txt.substring(0, 200)}`);
  }

  const data = await res.json();
  if (data.status !== 'ok') throw new Error(`FlareSolverr: ${data.message}`);
  return data.solution.response;
}

export async function enrichLeads(limit = 10) {
  const { leads } = getLeads({ limit: 100, score_min: 40 });
  const needsEnrich = leads.filter(l => !l.phone && !l.email && !l.website && !l.enrichment_tried);

  console.log(`[Enrich] ${needsEnrich.length} leads need enrichment`);
  let enriched = 0, failed = 0;

  for (const lead of needsEnrich.slice(0, limit)) {
    const name = (lead.business_name || lead.trade_name || '').trim();
    const city = lead.city || 'Vancouver';
    if (!name) { failed++; continue; }

    const searchName = name
      .replace(/\b(?:LTD|INC|CORP|LLC|LP|GP|BC|LTD\.|INC\.|CORP\.|MANAGEMENT|HOLDINGS|ENTERPRISES|LIMITED|INCORPORATED|CORPORATION)\b\.?\s*/gi, '')
      .replace(/\s+/g, ' ').trim() || name;

    // Query for the business name followed by city and "Vancouver"
    const query = `${searchName} ${city}`;

    console.log(`[Enrich] Searching "${searchName}" (${city})...`);

    try {
      const html = await searchViaFlare(query);

      // Extract links from organic results (h3 > a)
      const linkRegex = /<a[^>]*href="(https?:\/\/(?!google\.com|webcache)[^"]+)"[^>]*>(.*?)<\/a>/gi;
      const links = [];
      let m;
      while ((m = linkRegex.exec(html)) !== null) {
        const url = decodeGoogleUrl(m[1]);
        const text = m[2].replace(/<[^>]+>/g, '').trim();
        links.push({ url, text });
      }

      // Extract snippets/descriptions from results
      const snippetRegex = /<div[^>]*class="[^"]*(?:VwiC3b|lEBKkf)[^"]*"[^>]*>(.*?)<\/div>/gi;
      const snippets = [];
      while ((m = snippetRegex.exec(html)) !== null) {
        const text = m[1].replace(/<[^>]+>/g, '').trim();
        snippets.push(text);
      }

      // Combine all text from search results for phone/email extraction
      const resultText = [...snippets, ...links.map(l => l.text)].join(' ');

      // Extract phone from snippets (more likely to be correct)
      const phone = extractPhone(resultText);
      // Extract email from snippets
      const email = extractEmail(resultText);
      // Extract website from links
      const website = pickBestWebsite(links.map(l => l.url), searchName);

      const updates = {};
      if (phone) updates.phone = phone;
      if (email) updates.email = email;
      if (website) updates.website = website;

      if (Object.keys(updates).length > 0) {
        updateLead(lead.id, updates);
        enriched++;
        console.log(`[Enrich] ✅ ${name}: 📞${phone || '—'} ✉️${email || '—'} 🌐${(website || '—').substring(0, 50)}`);
      } else {
        updateLead(lead.id, { enrichment_tried: true });
        failed++;
        console.log(`[Enrich] ❌ ${name}: no contact found`);
      }
    } catch (e) {
      console.error(`[Enrich] Error for ${name}: ${e.message}`);
      updateLead(lead.id, { enrichment_tried: true });
      failed++;
    }

    await new Promise(r => setTimeout(r, 2500 + Math.random() * 1500));
  }

  return { enriched, failed, total: needsEnrich.length, remaining: needsEnrich.length - enriched - failed };
}

export async function enrichSingleLead(lead) {
  const name = (lead.business_name || lead.trade_name || '').trim();
  const city = lead.city || 'Vancouver';
  if (!name) return { phone: null, email: null, website: null };

  const searchName = name
    .replace(/\b(?:LTD|INC|CORP|LLC|LP|GP|BC|LTD\.|INC\.|CORP\.|MANAGEMENT|HOLDINGS|ENTERPRISES|LIMITED|INCORPORATED|CORPORATION)\b\.?\s*/gi, '')
    .replace(/\s+/g, ' ').trim() || name;

  try {
    const html = await searchViaFlare(`${searchName} ${city}`);

    const linkRegex = /<a[^>]*href="(https?:\/\/(?!google\.com|webcache)[^"]+)"[^>]*>(.*?)<\/a>/gi;
    const links = [];
    let m;
    while ((m = linkRegex.exec(html)) !== null) {
      const url = decodeGoogleUrl(m[1]);
      const text = m[2].replace(/<[^>]+>/g, '').trim();
      links.push({ url, text });
    }

    const snippetRegex = /<div[^>]*class="[^"]*(?:VwiC3b|lEBKkf)[^"]*"[^>]*>(.*?)<\/div>/gi;
    const snippets = [];
    while ((m = snippetRegex.exec(html)) !== null) {
      const text = m[1].replace(/<[^>]+>/g, '').trim();
      snippets.push(text);
    }

    const resultText = [...snippets, ...links.map(l => l.text)].join(' ');

    const phone = extractPhone(resultText);
    const email = extractEmail(resultText);
    const website = pickBestWebsite(links.map(l => l.url), searchName);

    const updates = {};
    if (phone) updates.phone = phone;
    if (email) updates.email = email;
    if (website) updates.website = website;

    if (Object.keys(updates).length > 0) {
      updateLead(lead.id, updates);
    } else {
      updateLead(lead.id, { enrichment_tried: true });
    }

    return { ...updates, id: lead.id };
  } catch (e) {
    console.error(`[Enrich] Error for ${name}: ${e.message}`);
    updateLead(lead.id, { enrichment_tried: true });
    return { phone: null, email: null, website: null, id: lead.id, error: e.message };
  }
}

// ===== Helpers =====

function decodeGoogleUrl(url) {
  try {
    if (url.startsWith('/url?q=')) {
      const u = new URL(url, 'https://google.com');
      return u.searchParams.get('q') || url;
    }
  } catch (e) { /* ignore */ }
  return url;
}

function extractPhone(text) {
  const p = /(\+1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g;
  const all = text.match(p);
  if (!all) return null;

  for (const num of all) {
    const clean = num.replace(/[^\d]/g, '');
    // Must be 10 digits (or 11 with +1)
    if (clean.length === 10 || (clean.length === 11 && clean.startsWith('1'))) {
      // Check it's not a date (year) or low number
      const areaCode = parseInt(clean.substring(clean.length === 11 ? 1 : 0, clean.length === 11 ? 4 : 3));
      if (areaCode >= 200 && areaCode <= 999) {
        return clean.length === 11 ? `+${clean}` : `+1${clean}`;
      }
    }
  }
  return null;
}

function extractEmail(text) {
  const m = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g);
  if (!m) return null;
  const skip = ['example.com', 'domain.com', '@domain', '@example'];
  for (const e of m) {
    const lower = e.toLowerCase();
    if (!skip.some(s => lower.includes(s))) return lower;
  }
  return null;
}

function pickBestWebsite(urls, businessName) {
  const skip = ['google.com', 'facebook.com', 'instagram.com', 'twitter.com', 'linkedin.com',
    'youtube.com', 'yelp.com', 'pinterest.com', 'reddit.com', 'wikipedia.org', 'tripadvisor',
    'yellowpages', 'bbb.org', 'canada411', 'yp.ca', 'cylex', 'hotfrog'];

  const words = businessName.toLowerCase().split(' ').filter(w => w.length > 2);

  const scored = urls
    .filter(u => !skip.some(d => u.includes(d)))
    .map(u => {
      let s = 0;
      const clean = u.replace(/[?#].*$/, ''); // strip query params for scoring
      words.forEach(w => { if (clean.toLowerCase().includes(w)) s += 20; });
      if (clean.includes('.ca')) s += 5;
      if (!u.includes('?')) s += 3;
      const pathParts = clean.split('/').length - 3; // fewer subdirectories = better
      if (pathParts <= 2) s += 5;
      return { url: clean, score: s };
    })
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  if (scored[0].score >= 5) return scored[0].url;
  return null;
}
