// Enrichment engine — 3-tier contact finder
// Tier 1: Scrape company website contact page
// Tier 2: Google Maps via FlareSolverr → phone
// Tier 3: LinkedIn dork → decision-maker profiles

import { getLeads, updateLead } from './db.js';

const FLARESOLVER = 'http://127.0.0.1:8191/v1';

// ===== FlareSolverr helpers =====

async function flareGet(url, label = '') {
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
    throw new Error(`FlareSolverr ${res.status}${label ? ` (${label})` : ''}: ${txt.substring(0, 200)}`);
  }
  const data = await res.json();
  if (data.status !== 'ok') throw new Error(`FlareSolverr${label ? ` (${label})` : ''}: ${data.message}`);
  return data.solution.response;
}

// ===== Generic page scraping =====

function extractPhone(text) {
  const p = /(\+1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g;
  const all = text.match(p);
  if (!all) return null;
  for (const num of all) {
    const clean = num.replace(/[^\d]/g, '');
    if (clean.length === 10 || (clean.length === 11 && clean.startsWith('1'))) {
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
  const skip = ['example.com', 'domain.com', '@domain', '@example', 'noreply', 'no-reply'];
  for (const e of m) {
    const lower = e.toLowerCase();
    if (!skip.some(s => lower.includes(s))) return lower;
  }
  return null;
}

function cleanBizName(name) {
  return name
    .replace(/\b(?:LTD|INC|CORP|LLC|LP|GP|BC|LTD\.|INC\.|CORP\.|MANAGEMENT|HOLDINGS|ENTERPRISES|LIMITED|INCORPORATED|CORPORATION)\b\.?\s*/gi, '')
    .replace(/\s+/g, ' ').trim() || name;
}

// ===== TIER 1: Scrape company website for contact info =====

async function tier1_websiteScrape(bizName, city) {
  // Step A: Google search to find the business website
  const query = encodeURIComponent(`${bizName} ${city} website`);
  const html = await flareGet(
    `https://www.google.com/search?q=${query}&hl=en&num=5`,
    'T1-find-site'
  );

  // Extract organic result links (non-google, non-social)
  const linkRegex = /<a[^>]*href="(\/url\?q=[^"&]+)[^"]*"[^>]*>(.*?)<\/a>/gi;
  const candidates = [];
  let m;
  const skipDomains = ['google.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com',
    'linkedin.com', 'youtube.com', 'yelp.com', 'pinterest.com', 'reddit.com', 'wikipedia.org',
    'tripadvisor', 'yellowpages', 'bbb.org', 'canada411', 'yp.ca', 'cylex', 'hotfrog',
    'manta.com', 'chamberofcommerce'];

  while ((m = linkRegex.exec(html)) !== null) {
    let url = m[1];
    if (url.startsWith('/url?q=')) {
      try {
        const u = new URL(url, 'https://google.com');
        url = decodeURIComponent(u.searchParams.get('q') || '');
      } catch { /* skip */ }
    }
    if (!url || !url.startsWith('http')) continue;
    const domain = new URL(url).hostname.replace('www.', '');
    if (skipDomains.some(d => domain.includes(d))) continue;
    const text = m[2].replace(/<[^>]+>/g, '').trim();
    candidates.push({ url, domain, text });
  }

  if (candidates.length === 0) return null;

  // Score and pick best website
  const words = bizName.toLowerCase().split(' ').filter(w => w.length > 2);
  const scored = candidates.map(c => {
    let s = 0;
    words.forEach(w => { if (c.url.toLowerCase().includes(w)) s += 20; });
    if (c.domain.endsWith('.ca')) s += 5;
    const pathParts = c.url.replace(/[?#].*$/, '').split('/').length - 3;
    if (pathParts <= 1) s += 5; // fewer subdirs = better
    if (c.url.includes('contact') || c.url.includes('about') || c.url.includes('location')) s -= 10; // skip contact pages as landing page
    return { ...c, score: s };
  }).sort((a, b) => b.score - a.score);

  const best = scored[0];
  if (best.score < 5) return null; // too generic

  const website = best.url.replace(/[?#].*$/, '').replace(/\/$/, '');

  // Step B: Scrape the contact/about page on the found website
  const contactPages = ['/contact', '/contact-us', '/contactus', '/about', '/about-us',
    '/aboutus', '/locations', '/get-in-touch', '/reach-us', '/support'];

  let allText = '';
  let pagesScraped = 0;

  for (const path of contactPages) {
    if (pagesScraped >= 3) break;
    try {
      const pageHtml = await flareGet(`${website}${path}`, `T1-scrape-${path}`);
      const text = pageHtml
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, ' ')
        .replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&[a-z]+;/g, ' ')
        .replace(/\s+/g, ' ');
      allText += ' ' + text;
      pagesScraped++;
    } catch {
      // page not found or blocked, try next
    }
    await new Promise(r => setTimeout(r, 800 + Math.random() * 600));
  }

  // Also scrape homepage if we got nothing from contact pages
  if (!allText.trim()) {
    try {
      const pageHtml = await flareGet(website, 'T1-scrape-home');
      const text = pageHtml
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&[a-z]+;/g, ' ')
        .replace(/\s+/g, ' ');
      allText = text;
    } catch { /* skip */ }
  }

  const phone = extractPhone(allText);
  const email = extractEmail(allText);

  return { phone, email, website, source: 'tier1_website' };
}

// ===== TIER 2: Google Maps scrape via FlareSolverr =====

async function tier2_googleMaps(bizName, city) {
  const query = encodeURIComponent(`${bizName} ${city} Canada`);
  const html = await flareGet(
    `https://www.google.com/maps/search/${query}`,
    'T2-maps'
  );

  // Google Maps injects data in script tags with __NUXT__ or inline JSON
  // Fallback: extract phone from visible text
  const text = html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ');

  const phone = extractPhone(text);
  if (phone) return { phone, source: 'tier2_maps' };

  // Try Google web search specifically for maps result
  const webHtml = await flareGet(
    `https://www.google.com/search?q=${encodeURIComponent(`${bizName} ${city}`)}&hl=en&num=5`,
    'T2-maps-fallback'
  );
  const webText = webHtml
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ');

  const webPhone = extractPhone(webText);
  // Also try extracting from knowledge panel / map snippet
  // Google often shows phone near "Call" button
  const callMatch = webHtml.match(/Call[\s\S]{0,30}?(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/i);
  const callPhone = callMatch ? extractPhone(callMatch[1]) : null;

  return {
    phone: callPhone || webPhone || null,
    source: 'tier2_maps'
  };
}

// ===== TIER 3: LinkedIn dorking =====

async function tier3_linkedIn(bizName, city) {
  const query = encodeURIComponent(`site:linkedin.com/in "${bizName}" ${city}`);
  const html = await flareGet(
    `https://www.google.com/search?q=${query}&hl=en&num=5`,
    'T3-linkedin'
  );

  const profileRegex = /<a[^>]*href="(\/url\?q=https:\/\/[^"&]*linkedin\.com[^"&]*)[^"]*"[^>]*>(.*?)<\/a>/gi;
  const profiles = [];
  let m;

  while ((m = profileRegex.exec(html)) !== null) {
    let url = m[1];
    if (url.startsWith('/url?q=')) {
      try {
        const u = new URL(url, 'https://google.com');
        url = decodeURIComponent(u.searchParams.get('q') || '');
      } catch { /* skip */ }
    }
    if (!url || !url.includes('linkedin.com/in/')) continue;
    const name = m[2].replace(/<[^>]+>/g, '').trim();
    profiles.push({ url, name });
  }

  // Extract LinkedIn profiles from knowledge panel too
  const kpMatch = html.match(/linkedin\.com\/in\/[a-zA-Z0-9_-]+/g);
  if (kpMatch) {
    for (const u of kpMatch) {
      if (!profiles.some(p => p.url.includes(u))) {
        profiles.push({ url: `https://www.${u}`, name: u.split('/').pop() });
      }
    }
  }

  // LinkedIn company page
  const companyQuery = encodeURIComponent(`site:linkedin.com/company "${bizName}" ${city}`);
  const companyHtml = await flareGet(
    `https://www.google.com/search?q=${companyQuery}&hl=en&num=3`,
    'T3-linkedin-company'
  );

  const companyRegex = /<a[^>]*href="(\/url\?q=https:\/\/[^"&]*linkedin\.com\/company[^"&]*)[^"]*"[^>]*>(.*?)<\/a>/gi;
  const companies = [];
  while ((m = companyRegex.exec(companyHtml)) !== null) {
    let url = m[1];
    if (url.startsWith('/url?q=')) {
      try {
        const u = new URL(url, 'https://google.com');
        url = decodeURIComponent(u.searchParams.get('q') || '');
      } catch { /* skip */ }
    }
    if (url && url.includes('linkedin.com/company')) {
      companies.push(url.replace(/[?#].*$/, '').replace(/\/$/, ''));
    }
  }

  const kpCompany = companyHtml.match(/linkedin\.com\/company\/[a-zA-Z0-9_-]+/g);
  if (kpCompany) {
    for (const u of kpCompany) {
      const fullUrl = `https://www.${u}`;
      if (!companies.includes(fullUrl)) companies.push(fullUrl);
    }
  }

  return {
    linkedin_profiles: profiles.length > 0 ? profiles : null,
    linkedin_company: companies.length > 0 ? companies[0] : null,
    source: 'tier3_linkedin'
  };
}

// ===== Main enrichment pipeline =====

async function enrichBusiness(bizName, city) {
  const name = cleanBizName(bizName);
  if (!name) return {};

  console.log(`[T1] Scraping website for "${name}"...`);

  // TIER 1: Company website scrape
  let result;
  try {
    result = await tier1_websiteScrape(name, city);
    if (result && (result.phone || result.email)) {
      console.log(`[T1] ✅ ${name}: 📞${result.phone || '—'} ✉️${result.email || '—'} 🌐${(result.website || '—').substring(0, 50)}`);
      return result;
    }
    console.log(`[T1] ❌ no contact on website, moving to Tier 2`);
  } catch (e) {
    console.log(`[T1] ⚠️ error: ${e.message}, moving to Tier 2`);
  }

  await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000));

  // TIER 2: Google Maps for phone
  console.log(`[T2] Checking Google Maps for "${name}"...`);
  try {
    const mapsResult = await tier2_googleMaps(name, city);
    if (mapsResult && mapsResult.phone) {
      console.log(`[T2] ✅ ${name}: 📞${mapsResult.phone}`);
      return { ...(result || {}), phone: mapsResult.phone, source: 'tier2_maps' };
    }
    console.log(`[T2] ❌ no phone from Maps, moving to Tier 3`);
  } catch (e) {
    console.log(`[T2] ⚠️ error: ${e.message}, moving to Tier 3`);
  }

  await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000));

  // TIER 3: LinkedIn dorking
  console.log(`[T3] Searching LinkedIn for "${name}"...`);
  try {
    const liResult = await tier3_linkedIn(name, city);
    if (liResult.linkedin_profiles || liResult.linkedin_company) {
      console.log(`[T3] ✅ ${name}: ${liResult.linkedin_profiles ? liResult.linkedin_profiles.length + ' profiles' : ''}${liResult.linkedin_company ? ' + company page' : ''}`);
      return {
        ...(result || {}),
        linkedin_profiles: liResult.linkedin_profiles,
        linkedin_company: liResult.linkedin_company,
        source: 'tier3_linkedin'
      };
    }
    console.log(`[T3] ❌ no LinkedIn found for ${name}`);
  } catch (e) {
    console.log(`[T3] ⚠️ error: ${e.message}`);
  }

  // Return whatever we got from any tier (even if empty)
  return result || {};
}

// ===== Public API =====

export async function enrichLeads(limit = 10, signal) {
  const { leads } = getLeads({ limit: 100, score_min: 40 });
  const needsEnrich = leads.filter(l => !l.phone && !l.email && !l.website && !l.linkedin_profiles && !l.linkedin_company && !l.enrichment_tried);

  console.log(`[Enrich] ${needsEnrich.length} leads need enrichment`);
  let enriched = 0, failed = 0;

  for (const lead of needsEnrich.slice(0, limit)) {
    if (signal?.aborted) {
      console.log('[Enrich] ⛔ aborted by user');
      break;
    }
    const name = (lead.business_name || lead.trade_name || '').trim();
    const city = lead.city || 'Vancouver';
    if (!name) { failed++; continue; }

    try {
      const result = await enrichBusiness(name, city);
      const updates = {};
      if (result.phone) updates.phone = result.phone;
      if (result.email) updates.email = result.email;
      if (result.website) updates.website = result.website;
      if (result.linkedin_profiles) updates.linkedin_profiles = result.linkedin_profiles;
      if (result.linkedin_company) updates.linkedin_company = result.linkedin_company;

      if (Object.keys(updates).length > 0) {
        updateLead(lead.id, updates);
        enriched++;
      } else {
        updateLead(lead.id, { enrichment_tried: true });
        failed++;
      }

      console.log(`[Enrich] ${Object.keys(updates).length > 0 ? '✅' : '❌'} ${name}: 📞${updates.phone || '—'} ✉️${updates.email || '—'} 🌐${updates.website ? updates.website.substring(0, 40) : '—'}`);
    } catch (e) {
      console.error(`[Enrich] ⛔ Error for ${name}: ${e.message}`);
      updateLead(lead.id, { enrichment_tried: true });
      failed++;
    }

    if (signal?.aborted) break;
    await new Promise(r => setTimeout(r, 2500 + Math.random() * 1500));
  }

  return { enriched, failed, total: needsEnrich.length, remaining: needsEnrich.length - enriched - failed, aborted: signal?.aborted || false };
}

export async function enrichSingleLead(lead) {
  const name = (lead.business_name || lead.trade_name || '').trim();
  const city = lead.city || 'Vancouver';
  if (!name) return { phone: null, email: null, website: null, id: lead.id };

  try {
    const result = await enrichBusiness(name, city);
    const updates = {};
    if (result.phone) updates.phone = result.phone;
    if (result.email) updates.email = result.email;
    if (result.website) updates.website = result.website;
    if (result.linkedin_profiles) updates.linkedin_profiles = result.linkedin_profiles;
    if (result.linkedin_company) updates.linkedin_company = result.linkedin_company;

    if (Object.keys(updates).length > 0) {
      updateLead(lead.id, updates);
      return { ...updates, id: lead.id };
    } else {
      updateLead(lead.id, { enrichment_tried: true });
      return { phone: null, email: null, website: null, id: lead.id };
    }
  } catch (e) {
    console.error(`[Enrich] Error for ${name}: ${e.message}`);
    updateLead(lead.id, { enrichment_tried: true });
    return { phone: null, email: null, website: null, id: lead.id, error: e.message };
  }
}
