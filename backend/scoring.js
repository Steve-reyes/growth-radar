// HVAC Load Classification Engine
// Scores businesses by their potential HVAC service need

const HVAC_LOAD_MAP = {
  // HIGH LOAD — restaurants, commercial kitchens, industrial
  'restaurant': { load: 'high', reason: 'Commercial kitchen — constant HVAC/ventilation need' },
  'fast food': { load: 'high', reason: 'High-turn commercial kitchen' },
  'cafe': { load: 'high', reason: 'Food prep ventilation required' },
  'bakery': { load: 'high', reason: 'Oven heat + ventilation' },
  'bar': { load: 'high', reason: 'Crowded space ventilation' },
  'brewery': { load: 'high', reason: 'Industrial fermentation HVAC' },
  'manufacturing': { load: 'high', reason: 'Industrial HVAC requirements' },
  'warehouse': { load: 'high', reason: 'Large space climate control' },
  'cold storage': { load: 'high', reason: 'Refrigeration + climate' },
  'grocery': { load: 'high', reason: 'Refrigeration + HVAC load' },
  'supermarket': { load: 'high', reason: 'Large refrigerated space' },
  'hotel': { load: 'high', reason: 'Multi-room HVAC + common areas' },
  'hospital': { load: 'high', reason: 'Critical HVAC + air quality' },
  'clinic': { load: 'medium', reason: 'Medical air quality requirements' },
  'medical': { load: 'medium', reason: 'HVAC for sensitive equipment' },
  'dental': { load: 'medium', reason: 'Patient comfort HVAC' },
  'gym': { load: 'high', reason: 'High occupancy + ventilation' },
  'fitness': { load: 'high', reason: 'High ventilation demand' },
  'school': { load: 'medium', reason: 'Multi-room HVAC system' },
  'daycare': { load: 'medium', reason: 'Air quality for children' },
  'office': { load: 'medium', reason: 'Commercial office HVAC' },
  'retail': { load: 'medium', reason: 'Customer comfort HVAC' },
  'store': { load: 'medium', reason: 'Retail space climate' },
  'salon': { load: 'medium', reason: 'Ventilation for chemicals' },
  'spa': { load: 'medium', reason: 'Climate + humidity control' },
  'laundry': { load: 'medium', reason: 'High heat + humidity' },
  'laundromat': { load: 'medium', reason: 'Heat + moisture load' },
  'automotive': { load: 'medium', reason: 'Garage ventilation' },
  'auto repair': { load: 'medium', reason: 'Exhaust ventilation needed' },
  'church': { load: 'medium', reason: 'Large gathering HVAC' },
  'community centre': { load: 'medium', reason: 'Multi-purpose HVAC' },
  'seniors home': { load: 'high', reason: 'Critical climate control' },
  'lab': { load: 'high', reason: 'Precision air handling' },
  'data center': { load: 'high', reason: 'Cooling-critical infrastructure' },
  'restaurant/bar': { load: 'high', reason: 'Commercial kitchen + bar' },
  'takeout': { load: 'medium', reason: 'Food prep ventilation' },
  'food service': { load: 'high', reason: 'Commercial food operation' },
  'industrial': { load: 'high', reason: 'Heavy HVAC requirements' },
  'commercial': { load: 'medium', reason: 'General commercial HVAC' },
};

const LOW_LOAD_TYPES = ['clothing', 'boutique', 'bookstore', 'gift shop', 'jewelry', 'art gallery', 'florist', 'pharmacy', 'convenience store', 'dry cleaner', 'tailor', 'shoe store'];

export function classifyBusinessType(rawType) {
  if (!rawType) return { load: 'unknown', reason: 'No business type data' };
  const t = rawType.toLowerCase().trim();

  // Check exact matches
  for (const [key, val] of Object.entries(HVAC_LOAD_MAP)) {
    if (t.includes(key)) return val;
  }

  // Check low load
  for (const key of LOW_LOAD_TYPES) {
    if (t.includes(key)) return { load: 'low', reason: 'Low HVAC load business' };
  }

  // Default: medium
  return { load: 'medium', reason: 'General commercial — assess further' };
}

export function calculateScore(lead) {
  let score = 0;
  const hvac = classifyBusinessType(lead.business_type || lead.property_use || '');

  // HVAC load score
  if (hvac.load === 'high') score += 40;
  else if (hvac.load === 'medium') score += 20;
  else if (hvac.load === 'low') score += 5;

  // Active status
  if (lead.status === 'Issued' || lead.status === 'Active') score += 15;

  // New business (recent = higher score)
  if (lead.first_seen) {
    const days = (Date.now() - new Date(lead.first_seen).getTime()) / 86400000;
    if (days < 7) score += 20;
    else if (days < 30) score += 10;
    else if (days < 90) score += 5;
  }

  // Project value boost (for permits)
  if (lead.project_value) {
    if (lead.project_value > 500000) score += 20;
    else if (lead.project_value > 100000) score += 15;
    else if (lead.project_value > 50000) score += 10;
    else if (lead.project_value > 10000) score += 5;
  }

  // Property use boost
  const use = (lead.property_use || '').toLowerCase();
  if (use.includes('commercial') || use.includes('industrial')) score += 10;
  if (use.includes('restaurant') || use.includes('food')) score += 15;

  return { score: Math.min(score, 100), hvac_load: hvac.load, hvac_reason: hvac.reason };
}

export function formatScore(score) {
  if (score >= 70) return '🔥 Hot';
  if (score >= 40) return '⚡ Warm';
  return '❄️ Cold';
}
