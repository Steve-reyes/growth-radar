// Vancouver Open Data Ingestion Engine
import { upsertLead, addPermit, startScan, finishScan } from './db.js';
import { calculateScore } from './scoring.js';

const BASE = 'https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets';
const ISED_API = 'https://ised-isde.canada.ca/api/opendata/corporations';

async function fetchAPI(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function scanBusinessLicences(limit = 100) {
  console.log(`[Licences] Scanning Vancouver business licences...`);
  const scan = startScan('licences');

  const url = `${BASE}/business-licences/records?limit=${limit}&order_by=issueddate%20DESC`;
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(url);
    const results = data.results || [];
    found = results.length;

    for (const r of results) {
      const name = r.businessname || r.businesstradename || '';
      if (!name) continue;

      const addr = [r.unit, r.house, r.street].filter(Boolean).join(' ');
      const btype = r.businesstype || '';
      const { score, hvac_load } = calculateScore({ business_type: btype, status: r.status, first_seen: new Date().toISOString() });

      const info = upsertLead({
        source: 'business_licence',
        source_id: r.licencersn || `${r.licencenumber}`,
        business_name: name,
        trade_name: r.businesstradename || null,
        address: addr,
        city: r.city || 'Vancouver',
        province: r.province || 'BC',
        postal_code: r.postalcode || null,
        business_type: btype,
        business_subtype: r.businesssubtype || null,
        status: r.status || 'Unknown',
        hvac_load,
        score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Licences] Found ${found}, new: ${newItems}`);
  } catch (e) {
    console.error(`[Licences] Error: ${e.message}`);
  }

  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanBuildingPermits(limit = 100) {
  console.log(`[Permits] Scanning Vancouver building permits...`);
  const scan = startScan('permits');

  const url = `${BASE}/issued-building-permits/records?limit=${limit}&order_by=issuedate%20DESC`;
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(url);
    const results = data.results || [];
    found = results.length;

    for (const r of results) {
      const addr = r.address || '';
      const contractor = r.building_contractor || '';
      const applicant = r.applicant || '';
      const puse = r.property_use || '';
      const workType = r.typeofwork || '';
      const value = r.projectvalue || 0;

      const { score, hvac_load } = calculateScore({
        property_use: puse, project_value: value,
        first_seen: new Date().toISOString(), status: 'Issued'
      });

      addPermit({
        permit_number: r.permitnumber || '',
        address: addr,
        project_description: r.projectdescription || '',
        project_value: value,
        type_of_work: workType,
        permit_category: r.permitcategory || '',
        applicant,
        building_contractor: contractor,
        property_use: puse,
        geo_local_area: r.geolocalarea || '',
        issue_date: r.issuedate || '',
        year_month: r.yearmonth || '',
        hvac_load,
        score,
      });

      // Also create lead from contractor
      const leadName = contractor || applicant;
      const permitName = leadName || `${r.permitcategory || workType}`;
      const projDesc = (r.projectdescription || '').substring(0, 200);
      // Use short project type as name if it's a new build/housing project with generic contractor
      const displayName = (workType === 'New Building' || r.permitcategory?.includes('New Build'))
        ? `${r.permitcategory || 'New Building'} — ${addr.substring(0, 40)}`
        : permitName;
      if (displayName) {
        const info = upsertLead({
          source: 'building_permit',
          source_id: r.permitnumber || `${Date.now()}`,
          business_name: displayName,
          project_description: projDesc,
          address: addr,
          city: r.geolocalarea || 'Vancouver',
          province: 'BC',
          business_type: `Permit: ${puse} / ${workType}`,
          hvac_load,
          score,
        });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Permits] Found ${found}, new: ${newItems}`);
  } catch (e) {
    console.error(`[Permits] Error: ${e.message}`);
  }

  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanISED(limit = 20) {
  console.log(`[ISED] Scanning Canada federal corporate registry...`);
  const scan = startScan('ised');
  let found = 0, newItems = 0;
  try {
    // ISED API - search for BC corporations
    for (const suffix of ['LTD.', 'INC.', 'CORP.', 'LLC.']) {
      const url = `${ISED_API}?query=*${encodeURIComponent(suffix)}&jurisdiction=BC&limit=10&offset=0`;
      const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!res.ok) continue;
      const data = await res.json();
      const results = data.results || data || [];
      for (const r of (Array.isArray(results) ? results : [])) {
        const name = r.corporationName || r.businessName || '';
        if (!name) continue;
        const addr = [r.addressLine1, r.addressLine2, r.city].filter(Boolean).join(', ');
        const { score, hvac_load } = calculateScore({ business_type: 'Corporation', first_seen: new Date().toISOString(), status: 'Active' });
        const info = upsertLead({
          source: 'ised_federal',
          source_id: r.corporationNumber || `${Date.now()}_${name}`,
          business_name: name,
          address: addr,
          city: r.city || 'BC',
          province: 'BC',
          business_type: r.corporationType || 'Federal Corporation',
          status: 'Active',
          hvac_load,
          score,
        });
        if (info.changes > 0) newItems++;
        found++;
      }
    }
    console.log(`[ISED] Found ${found}, new: ${newItems}`);
  } catch (e) {
    console.error(`[ISED] Error: ${e.message}`);
  }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanAll() {
  console.log('=== Growth Radar Scan ===');
  const l = await scanBusinessLicences();
  const p = await scanBuildingPermits();
  const i = await scanISED();
  console.log(`=== Scan Complete: ${l.found + p.found + i.found} items, ${l.newItems + p.newItems + i.newItems} new ===`);
  return { licences: l, permits: p, ised: i };
}
