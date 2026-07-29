// Growth Radar Ingestion Engine — Multi-City Open Data Ingestion
import { upsertLead, addPermit, startScan, finishScan } from './db.js';
import { calculateScore } from './scoring.js';

// ── API Base URLs ──────────────────────────────────────────────────────
const VANCOUVER_ODS = 'https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets';
const TORONTO_CKAN = 'https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action';
const CALGARY_SODA = 'https://data.calgary.ca/resource';
const EDMONTON_SODA = 'https://data.edmonton.ca/resource';
const SURREY_AGS = 'https://services5.arcgis.com/YRpe0VKTJytZSSIB/arcgis/rest/services';

async function fetchAPI(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API ${res.status}: ${res.statusText}`);
  return res.json();
}

// ── VANCOUVER (Opendatasoft) ───────────────────────────────────────────

export async function scanVancouverLicences(limit = 100) {
  console.log(`[Vancouver] Scanning business licences...`);
  const scan = startScan('vancouver_licences');
  const url = `${VANCOUVER_ODS}/business-licences/records?limit=${limit}&order_by=issueddate%20DESC`;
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
        source: 'vancouver_licence', source_id: r.licencersn || `${r.licencenumber}`,
        business_name: name, trade_name: r.businesstradename || null,
        address: addr, city: r.city || 'Vancouver', province: 'BC',
        postal_code: r.postalcode || null, business_type: btype,
        business_subtype: r.businesssubtype || null, status: r.status || 'Unknown',
        hvac_load, score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Vancouver] Licences: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Vancouver] Licences error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanVancouverPermits(limit = 100) {
  console.log(`[Vancouver] Scanning building permits...`);
  const scan = startScan('vancouver_permits');
  const url = `${VANCOUVER_ODS}/issued-building-permits/records?limit=${limit}&order_by=issuedate%20DESC`;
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
      const { score, hvac_load } = calculateScore({ property_use: puse, project_value: value, first_seen: new Date().toISOString(), status: 'Issued' });

      addPermit({ permit_number: r.permitnumber || '', address: addr, project_description: r.projectdescription || '', project_value: value, type_of_work: workType, permit_category: r.permitcategory || '', applicant, building_contractor: contractor, property_use: puse, geo_local_area: r.geolocalarea || '', issue_date: r.issuedate || '', year_month: r.yearmonth || '', hvac_load, score, city: 'Vancouver' });

      const leadName = contractor || applicant;
      const permitName = leadName || `${r.permitcategory || workType}`;
      const displayName = (workType === 'New Building' || r.permitcategory?.includes('New Build'))
        ? `${r.permitcategory || 'New Building'} — ${addr.substring(0, 40)}` : permitName;
      if (displayName) {
        const info = upsertLead({ source: 'vancouver_permit', source_id: r.permitnumber || `${Date.now()}`, business_name: displayName, project_description: (r.projectdescription || '').substring(0, 200), address: addr, city: r.geolocalarea || 'Vancouver', province: 'BC', business_type: `Permit: ${puse} / ${workType}`, hvac_load, score });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Vancouver] Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Vancouver] Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── TORONTO (CKAN) ─────────────────────────────────────────────────────

const TORONTO_LICENCE_RESOURCE = '169e90ba-3ae0-43dd-8b2f-919e87002f50';
const TORONTO_PERMIT_RESOURCE = '6d0229af-bc54-46de-9c2b-26759b01dd05';

export async function scanTorontoLicences(limit = 100) {
  console.log(`[Toronto] Scanning business licences...`);
  const scan = startScan('toronto_licences');
  const url = `${TORONTO_CKAN}/datastore_search?resource_id=${TORONTO_LICENCE_RESOURCE}&limit=${limit}&sort=Issued%20desc`;
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(url);
    const records = data.result?.records || [];
    found = records.length;
    for (const r of records) {
      const name = r['Operating Name'] || r['Client Name'] || '';
      if (!name) continue;
      const addr = [r['Licence Address Line 1'], r['Licence Address Line 2'], r['Licence Address Line 3']].filter(Boolean).join(', ');
      const btype = r['Category'] || '';
      const { score, hvac_load } = calculateScore({ business_type: btype, first_seen: new Date().toISOString(), status: r['Cancel Date'] ? 'Cancelled' : 'Active' });
      const info = upsertLead({
        source: 'toronto_licence', source_id: r['Licence No.'] || r._id,
        business_name: name, address: addr, city: 'Toronto', province: 'ON',
        postal_code: null, business_type: btype,
        phone: r['Business Phone'] || null, status: r['Cancel Date'] ? 'Cancelled' : 'Active',
        hvac_load, score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Toronto] Licences: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Toronto] Licences error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanTorontoPermits(limit = 100) {
  console.log(`[Toronto] Scanning building permits...`);
  const scan = startScan('toronto_permits');
  const url = `${TORONTO_CKAN}/datastore_search?resource_id=${TORONTO_PERMIT_RESOURCE}&limit=${limit}&sort=ISSUED_DATE%20desc`;
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(url);
    const records = data.result?.records || [];
    found = records.length;
    for (const r of records) {
      const addr = [r.STREET_NUM, r.STREET_NAME, r.STREET_TYPE].filter(Boolean).join(' ');
      const puse = r.CURRENT_USE || '';
      const work = r.WORK || '';
      const value = parseFloat(r.VALUE) || 0;
      const applicant = r.APPLICANT || '';
      const status = r.STATUS || 'Unknown';
      const { score, hvac_load } = calculateScore({ property_use: puse, project_value: value, first_seen: new Date().toISOString(), status });

      addPermit({ permit_number: r.PERMIT_NUM || '', address: addr, project_value: value, type_of_work: work, applicant, property_use: puse, issue_date: r.ISSUED_DATE || '', hvac_load, score, city: 'Toronto' });

      if (applicant) {
        const info = upsertLead({ source: 'toronto_permit', source_id: r.PERMIT_NUM || `${Date.now()}`, business_name: applicant, address: addr, city: 'Toronto', province: 'ON', business_type: `Permit: ${puse} / ${work}`, hvac_load, score, status });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Toronto] Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Toronto] Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── CALGARY (Socrata) ──────────────────────────────────────────────────

export async function scanCalgaryLicences(limit = 100) {
  console.log(`[Calgary] Scanning business licences...`);
  const scan = startScan('calgary_licences');
  const url = `${CALGARY_SODA}/vdjc-pybd.json?$limit=${limit}&$order=first_iss_dt%20DESC`;
  let found = 0, newItems = 0;

  try {
    const results = await fetchAPI(url);
    found = results.length;
    for (const r of results) {
      const name = r.tradename || '';
      if (!name) continue;
      const btype = r.licencetypes || '';
      const { score, hvac_load } = calculateScore({ business_type: btype, first_seen: new Date().toISOString(), status: r.jobstatusdesc || 'Active' });
      const info = upsertLead({
        source: 'calgary_licence', source_id: r.getbusid || '',
        business_name: name, address: r.address || '', city: 'Calgary', province: 'AB',
        business_type: btype, status: r.jobstatusdesc || 'Active', hvac_load, score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Calgary] Licences: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Calgary] Licences error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanCalgaryPermits(limit = 100) {
  console.log(`[Calgary] Scanning building permits...`);
  const scan = startScan('calgary_permits');
  const url = `${CALGARY_SODA}/c2es-76ed.json?$limit=${limit}&$order=issueddate%20DESC`;
  let found = 0, newItems = 0;

  try {
    const results = await fetchAPI(url);
    found = results.length;
    for (const r of results) {
      const addr = r.originaladdress || '';
      const puse = r.permittype || '';
      const work = r.workclass || r.permitclass || '';
      const value = parseFloat(r.estprojectcost) || 0;
      const applicant = r.applicantname || r.contractorname || '';
      const { score, hvac_load } = calculateScore({ property_use: puse, project_value: value, first_seen: new Date().toISOString(), status: r.statuscurrent || 'Issued' });

      addPermit({ permit_number: r.permitnum || '', address: addr, project_value: value, type_of_work: work, applicant, property_use: puse, issue_date: r.issueddate || '', hvac_load, score, city: 'Calgary' });

      if (applicant) {
        const info = upsertLead({ source: 'calgary_permit', source_id: r.permitnum || `${Date.now()}`, business_name: applicant, address: addr, city: r.communityname || 'Calgary', province: 'AB', business_type: `Permit: ${puse} / ${work}`, hvac_load, score, status: r.statuscurrent || 'Issued' });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Calgary] Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Calgary] Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── CALGARY — Mechanical/HVAC Permits ──────────────────────────────────

export async function scanCalgaryHVACPermits(limit = 100) {
  console.log(`[Calgary] Scanning mechanical/HVAC permits...`);
  const scan = startScan('calgary_hvac');
  const url = `${CALGARY_SODA}/cdrc-r4u8.json?$limit=${limit}&$order=permitissueddate%20DESC`;
  let found = 0, newItems = 0;

  try {
    const results = await fetchAPI(url);
    found = results.length;
    for (const r of results) {
      const addr = r.originaladdress || '';
      const applicant = r.applicant || r.contractor || '';
      const value = 0; // HVAC dataset doesn't always have cost
      const { score, hvac_load } = calculateScore({ property_use: 'Mechanical/HVAC', project_value: 0, first_seen: new Date().toISOString(), status: r.statuscurrent || 'Issued' });

      addPermit({ permit_number: r.permitnum || '', address: addr, project_value: value, type_of_work: 'Mechanical/HVAC', applicant, building_contractor: r.contractor || '', issue_date: r.permitissueddate || r.permitcompleteddate || '', hvac_load, score: score + 15, city: 'Calgary' });

      if (applicant) {
        const info = upsertLead({ source: 'calgary_hvac_permit', source_id: r.permitnum || `${Date.now()}`, business_name: applicant, address: addr, city: 'Calgary', province: 'AB', business_type: 'Mechanical/HVAC Permit', hvac_load, score: score + 15, status: r.statuscurrent || 'Issued' });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Calgary] HVAC Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Calgary] HVAC Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── EDMONTON (Socrata) ─────────────────────────────────────────────────

export async function scanEdmontonLicences(limit = 100) {
  console.log(`[Edmonton] Scanning business licences...`);
  const scan = startScan('edmonton_licences');
  const url = `${EDMONTON_SODA}/qhi4-bdpu.json?$limit=${limit}&$order=most_recent_issue_date%20DESC`;
  let found = 0, newItems = 0;

  try {
    const results = await fetchAPI(url);
    found = results.length;
    for (const r of results) {
      const name = r.business_name || '';
      if (!name) continue;
      const btype = r.business_licence_category || r.licencetype || '';
      const { score, hvac_load } = calculateScore({ business_type: btype, first_seen: new Date().toISOString(), status: r.expiry_date ? (new Date(r.expiry_date) < new Date() ? 'Expired' : 'Active') : 'Active' });
      const info = upsertLead({
        source: 'edmonton_licence', source_id: r.externalid || '',
        business_name: name, address: r.business_address || '', city: 'Edmonton', province: 'AB',
        business_type: btype, status: r.expiry_date ? (new Date(r.expiry_date) < new Date() ? 'Expired' : 'Active') : 'Active', hvac_load, score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Edmonton] Licences: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Edmonton] Licences error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanEdmontonPermits(limit = 100) {
  console.log(`[Edmonton] Scanning building permits...`);
  const scan = startScan('edmonton_permits');
  const url = `${EDMONTON_SODA}/24uj-dj8v.json?$limit=${limit}&$order=issue_date%20DESC`;
  let found = 0, newItems = 0;

  try {
    const results = await fetchAPI(url);
    found = results.length;
    for (const r of results) {
      const addr = r.address || '';
      const puse = r.building_type || '';
      const work = r.job_category || r.work_type || '';
      const value = parseFloat(r.construction_value) || 0;
      const desc = r.job_description || '';
      const { score, hvac_load } = calculateScore({ property_use: puse, project_value: value, first_seen: new Date().toISOString(), status: 'Issued' });

      addPermit({ permit_number: r.permit_number || '', address: addr, project_value: value, project_description: desc, type_of_work: work, property_use: puse, issue_date: r.issue_date || '', hvac_load, score, city: 'Edmonton' });

      // Edmonton permits don't always have applicant names, use address as lead key
      if (addr) {
        const info = upsertLead({ source: 'edmonton_permit', source_id: r.permit_number || `${Date.now()}`, business_name: `${work} — ${addr.substring(0, 40)}`, address: addr, city: r.neighbourhood || 'Edmonton', province: 'AB', business_type: `Permit: ${puse} / ${work}`, project_description: desc.substring(0, 200), hvac_load, score });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Edmonton] Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Edmonton] Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── SURREY (ArcGIS) ────────────────────────────────────────────────────

const SURREY_LICENCE_URL = `${SURREY_AGS}/Business%20Licenses/FeatureServer/0/query?where=1%3D1&outFields=*&returnGeometry=false&f=json`;
const SURREY_PERMIT_URL = `${SURREY_AGS}/IssuedBuildingPermits/FeatureServer/0/query?where=1%3D1&outFields=*&returnGeometry=false&f=json`;

export async function scanSurreyLicences(limit = 200) {
  console.log(`[Surrey] Scanning business licences...`);
  const scan = startScan('surrey_licences');
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(`${SURREY_LICENCE_URL}&resultRecordCount=${limit}`);
    const features = data.features || [];
    found = features.length;
    for (const f of features) {
      const r = f.attributes || {};
      const name = r.BusinessName || '';
      if (!name) continue;
      const btype = r.BusinessCategory || r.LicenseType || '';
      const { score, hvac_load } = calculateScore({ business_type: btype, first_seen: new Date().toISOString(), status: 'Active' });
      const info = upsertLead({
        source: 'surrey_licence', source_id: r.OBJECTID || '',
        business_name: name, address: r.Address || '', city: 'Surrey', province: 'BC',
        phone: r.PhoneNumber || null, postal_code: r.PostalCode || null,
        business_type: btype, hvac_load, score,
      });
      if (info.changes > 0) newItems++;
    }
    console.log(`[Surrey] Licences: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Surrey] Licences error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

export async function scanSurreyPermits(limit = 200) {
  console.log(`[Surrey] Scanning building permits...`);
  const scan = startScan('surrey_permits');
  let found = 0, newItems = 0;

  try {
    const data = await fetchAPI(`${SURREY_PERMIT_URL}&resultRecordCount=${limit}`);
    const features = data.features || [];
    found = features.length;
    for (const f of features) {
      const r = f.attributes || {};
      const addr = r.ProjectAddress || '';
      const contractor = r.BuildingGeneralContractorOrganization || '';
      const applicant = r.ApplicantOrganization || '';
      const work = r.WorkDescription || '';
      const sub = r.SubDescription || '';
      const value = r.ValueOfConstruction || 0;
      const { score, hvac_load } = calculateScore({ property_use: work, project_value: value, first_seen: new Date().toISOString(), status: 'Issued' });

      addPermit({
        permit_number: r.PermitNumber || '', address: addr, project_value: value,
        type_of_work: work, project_description: sub || '',
        building_contractor: contractor, applicant, issue_date: r.IssuedDate || '',
        hvac_load, score, city: 'Surrey',
      });

      const leadName = contractor || applicant || `${work} — ${addr.substring(0, 40)}`;
      if (leadName) {
        const info = upsertLead({ source: 'surrey_permit', source_id: r.PermitNumber || `${Date.now()}`, business_name: leadName, address: addr, city: 'Surrey', province: 'BC', business_type: `Permit: ${work} / ${sub}`, hvac_load, score });
        if (info.changes > 0) newItems++;
      }
    }
    console.log(`[Surrey] Permits: ${found} found, ${newItems} new`);
  } catch (e) { console.error(`[Surrey] Permits error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── ISED Canada Federal Registry ───────────────────────────────────────

const ISED_API = 'https://ised-isde.canada.ca/api/opendata/corporations';

export async function scanISED(limit = 20) {
  console.log(`[ISED] Scanning Canada federal corporate registry...`);
  const scan = startScan('ised');
  let found = 0, newItems = 0;
  try {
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
        const info = upsertLead({ source: 'ised_federal', source_id: r.corporationNumber || `${Date.now()}_${name}`, business_name: name, address: addr, city: r.city || 'BC', province: 'BC', business_type: r.corporationType || 'Federal Corporation', status: 'Active', hvac_load, score });
        if (info.changes > 0) newItems++;
        found++;
      }
    }
    console.log(`[ISED] Found ${found}, new: ${newItems}`);
  } catch (e) { console.error(`[ISED] Error: ${e.message}`); }
  finishScan(scan.id, found, newItems);
  return { found, newItems };
}

// ── SCAN ALL ───────────────────────────────────────────────────────────

export async function scanAll() {
  console.log('=== Growth Radar Multi-City Scan ===');
  const results = {};

  // Vancouver
  results.vancouver_licences = await scanVancouverLicences();
  results.vancouver_permits = await scanVancouverPermits();

  // Toronto
  results.toronto_licences = await scanTorontoLicences();
  results.toronto_permits = await scanTorontoPermits();

  // Calgary
  results.calgary_licences = await scanCalgaryLicences();
  results.calgary_permits = await scanCalgaryPermits();
  results.calgary_hvac = await scanCalgaryHVACPermits();

  // Edmonton
  results.edmonton_licences = await scanEdmontonLicences();
  results.edmonton_permits = await scanEdmontonPermits();

  // Surrey
  results.surrey_licences = await scanSurreyLicences();
  results.surrey_permits = await scanSurreyPermits();

  // ISED
  results.ised = await scanISED();

  const totalFound = Object.values(results).reduce((s, v) => s + v.found, 0);
  const totalNew = Object.values(results).reduce((s, v) => s + v.newItems, 0);
  console.log(`=== Scan Complete: ${totalFound} items, ${totalNew} new ===`);
  return results;
}

// keep backward compat
export { scanVancouverLicences as scanBusinessLicences, scanVancouverPermits as scanBuildingPermits };
