// Hermes Agent — Outreach draft generator

import { updateLead } from './db.js';

export async function generateOutreach(lead) {
  const name = lead.business_name || lead.trade_name || 'Business';
  const address = lead.address || '';
  const btype = lead.business_type || 'commercial';
  const hvac = lead.hvac_load || 'medium';
  const contract = lead.building_contractor || lead.applicant || '';
  const score = lead.score || 50;

  let opening, body, closing;

  if (score >= 70) {
    opening = `Hi ${name} team,`;
    body = `I noticed ${name} is operating at ${address || 'your Vancouver location'}. With your type of commercial operation, having reliable HVAC isn't just about comfort — it's about compliance, efficiency, and protecting your equipment investment.`;
    body += `\n\nWe specialize in helping ${btype.includes('Permit') ? 'commercial properties' : btype} in Vancouver reduce HVAC energy costs by up to 30% while ensuring full code compliance.`;
    closing = `Would you be open to a free commercial energy efficiency assessment?`;
  } else if (score >= 40) {
    opening = `Hi ${name} team,`;
    body = `I came across ${name} at ${address || 'your Vancouver location'}. As your business grows, having a reliable HVAC partner ensures your equipment stays efficient and your customers stay comfortable year-round.`;
    body += `\n\nWe provide commercial HVAC maintenance, repair, and installation services throughout Vancouver.`;
    closing = `Interested in learning how we can help maintain your systems?`;
  } else {
    opening = `Hi there,`;
    body = `I'm reaching out because we provide commercial HVAC services in Vancouver. If ${name} ever needs heating, cooling, or ventilation maintenance, we'd be happy to help.`;
    closing = `Let me know if we can be of service!`;
  }

  if (contract) {
    body += `\n\nI also noticed your recent work in the area as ${contract}. We partner with contractors to ensure seamless HVAC on new builds and renovations.`;
  }

  const draft = `${opening}\n\n${body}\n\n${closing}`;

  // Save to DB
  if (lead.id) {
    updateLead(lead.id, { outreach_draft: draft });
  }

  return draft;
}

export async function batchGenerateOutreach(leads) {
  const results = [];
  for (const lead of leads) {
    try {
      const draft = await generateOutreach(lead);
      results.push({ id: lead.id, name: lead.business_name, status: 'ok' });
    } catch (e) {
      results.push({ id: lead.id, name: lead.business_name, status: 'error', error: e.message });
    }
  }
  return results;
}
