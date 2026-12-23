import fs from 'fs';
import connectDB from '../config/db.js';
import { Lead, User, Branch, FollowUp } from '../models/index.js';

function cleanPhone(val) {
  const digits = String(val || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits || '9999999999';
}

function mapBranchCode(placeRaw) {
  const p = String(placeRaw || '').toLowerCase();
  if (p.includes('amritsar')) return 'AMRITSAR';
  if (p.includes('jalandhar') || p.includes('phagwara') || p.includes('kapurthala') || p.includes('hoshiarpur')) return 'JALANDHAR';
  if (p.includes('jagadhari') || p.includes('yamuna') || p.includes('ambala')) return 'JAGADHARI';
  if (p.includes('sonepat') || p.includes('sonipat') || p.includes('panipat') || p.includes('rohtak') || p.includes('haryana') || p.includes('karnal') || p.includes('hisar')) return 'SONEPAT';
  if (p.includes('ludhiana') || p.includes('punjab') || p.includes('zirakpur') || p.includes('mohali') || p.includes('chandigarh') || p.includes('patiala') || p.includes('bathinda')) return 'LUDHIANA';
  return 'DELHI';
}

const PLACE_LOCATION_MAP = {
  amritsar: { city: 'Amritsar', state: 'Punjab' },
  bathinda: { city: 'Bathinda', state: 'Punjab' },
  'dera bassi': { city: 'Mohali', state: 'Punjab' },
  fazilka: { city: 'Fazilka', state: 'Punjab' },
  hoshiarpur: { city: 'Hoshiarpur', state: 'Punjab' },
  jalandhar: { city: 'Jalandhar', state: 'Punjab' },
  ludhiana: { city: 'Ludhiana', state: 'Punjab' },
  mehalpur: { city: 'Hoshiarpur', state: 'Punjab' },
  moga: { city: 'Moga', state: 'Punjab' },
  mohali: { city: 'Mohali', state: 'Punjab' },
  mukerian: { city: 'Hoshiarpur', state: 'Punjab' },
  patiala: { city: 'Patiala', state: 'Punjab' },
  rajpura: { city: 'Patiala', state: 'Punjab' },
  rupnagar: { city: 'Rupnagar', state: 'Punjab' },
  zirakpur: { city: 'Mohali', state: 'Punjab' },
  punjab: { city: 'Ludhiana', state: 'Punjab' },
  chandigarh: { city: 'Chandigarh', state: 'Chandigarh' },
  faridabad: { city: 'Faridabad', state: 'Haryana' },
  gurgaon: { city: 'Gurugram', state: 'Haryana' },
  gurugram: { city: 'Gurugram', state: 'Haryana' },
  panchkula: { city: 'Panchkula', state: 'Haryana' },
  haryana: { city: 'Gurugram', state: 'Haryana' },
  delhi: { city: 'New Delhi', state: 'Delhi' },
  ghaziabad: { city: 'Ghaziabad', state: 'Uttar Pradesh' },
  noida: { city: 'Gautam Buddha Nagar', state: 'Uttar Pradesh' },
  'uttar pradesh': { city: 'Lucknow', state: 'Uttar Pradesh' },
  bilaspur: { city: 'Bilaspur', state: 'Himachal Pradesh' },
  'himachal pradesh': { city: 'Shimla', state: 'Himachal Pradesh' },
  uttrakhand: { city: 'Dehradun', state: 'Uttarakhand' },
  uttarakhand: { city: 'Dehradun', state: 'Uttarakhand' },
  'jammu kashmir': { city: 'Jammu', state: 'Jammu & Kashmir' },
  bihar: { city: 'Patna', state: 'Bihar' },
  chhattisgarh: { city: 'Raipur', state: 'Chhattisgarh' },
  gujarat: { city: 'Ahmedabad', state: 'Gujarat' },
  karnataka: { city: 'Bengaluru', state: 'Karnataka' },
  maharashtra: { city: 'Mumbai', state: 'Maharashtra' },
  rajasthan: { city: 'Jaipur', state: 'Rajasthan' }
};

function mapPlaceToLocation(placeRaw) {
  const key = String(placeRaw || '').trim().toLowerCase();
  return PLACE_LOCATION_MAP[key] || { city: placeRaw || '', state: placeRaw || '' };
}

function matchUserByFollowUp(byRaw, usersByName) {
  const b = String(byRaw || '').trim().toLowerCase();
  if (!b) return null;
  if (b === 'rns') return usersByName['RAM NIWAS'];
  if (b.includes('seth')) return usersByName['MR. ANIL SETH'];
  if (b === 'rg') return usersByName['MR ROHAN GUPTA'];
  if (b.includes('p.k') || b.includes('prabhakar')) return usersByName['PRABHAKAR JHA'];
  if (b.includes('deepak')) return usersByName['DEEPAK KUMAR GUPTA'];
  if (b.includes('ajay')) return usersByName['AJAY BHATIA'];
  if (b.includes('sumit')) return usersByName['SUMIT BHATNAGAR'];
  if (b.includes('sanjeev')) return usersByName['SANJEEV ATWAL'];
  if (b.includes('amritanshu')) return usersByName['AMRITANSHU'];
  return null;
}

function parseExcelDate(str) {
  const s = String(str || '').trim();
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(year, month - 1, day, 10, 30, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function run() {
  await connectDB();

  const branches = await Branch.find({}).lean();
  const branchByCode = {};
  for (const br of branches) {
    branchByCode[br.code.toUpperCase()] = br;
  }

  const users = await User.find({}).lean();
  const usersByName = {};
  for (const u of users) {
    usersByName[u.name.toUpperCase()] = u;
  }

  const admin = usersByName['MR ROHAN GUPTA'] || users[0];

  const oldLeads = await Lead.find({ leadNumber: /^LD-/ }, { _id: 1 }).lean();
  if (oldLeads.length) {
    const oldIds = oldLeads.map((l) => l._id);
    await FollowUp.deleteMany({ leadId: { $in: oldIds } });
  }
  await Lead.deleteMany({ leadNumber: /^LD-/ });

  const rows = JSON.parse(
    fs.readFileSync(new URL('./latestWarmLeads.json', import.meta.url), 'utf-8')
  );

  const leadsToInsert = [];
  const followUpDates = [];
  let seq = 1;

  for (const r of rows) {
    const customerName = String(r.customerName || '').trim();
    if (!customerName) continue;

    const rawStatus = String(r.status || '').trim().toLowerCase();
    let priority = 'Warm';
    if (rawStatus === 'hot') priority = 'Hot';
    else if (rawStatus === 'cold') priority = 'Cold';

    const address = String(r.address || '').trim();
    const place = String(r.place || '').trim();
    const contactPerson = String(r.contactPerson || '').trim();
    const phone = cleanPhone(r.phone);
    const followUpBy = String(r.followUpBy || '').trim();

    const branchCode = mapBranchCode(place);
    const branch = branchByCode[branchCode] || branches[0];

    let assignedTo = matchUserByFollowUp(followUpBy, usersByName);
    if (!assignedTo && branch?.managerId) {
      assignedTo = users.find((u) => String(u._id) === String(branch.managerId)) || admin;
    }
    if (!assignedTo) assignedTo = admin;

    const assignedById = assignedTo.managerId || admin._id;

    const leadNumber = `LD-${String(seq).padStart(2, '0')}`;
    seq++;

    followUpDates.push(parseExcelDate(r.nextFollowUp));

    const { city, state } = mapPlaceToLocation(place);
    leadsToInsert.push({
      leadNumber,
      name: contactPerson || customerName,
      company: customerName,
      phone,
      city,
      district: city,
      state,
      siteLocation: address,
      source: 'Excel Import',
      priority,
      stage: 'New',
      status: 'Active',
      active: true,
      branchId: assignedTo?.branchId || branch?._id || null,
      assignedToId: assignedTo._id,
      assignedById,
      createdById: admin._id,
      stageHistory: [{ stage: 'New', by: 'System' }]
    });
  }

  const inserted = await Lead.insertMany(leadsToInsert);

  const followUpsToInsert = [];
  for (let idx = 0; idx < inserted.length; idx++) {
    const followUpAt = followUpDates[idx];
    if (!followUpAt) continue;
    const lead = inserted[idx];
    followUpsToInsert.push({
      leadId: lead._id,
      createdById: lead.assignedById || admin._id,
      assignedToId: lead.assignedToId,
      type: 'Call',
      title: `Follow-up with ${lead.name}`,
      followUpAt
    });
  }

  if (followUpsToInsert.length) {
    await FollowUp.insertMany(followUpsToInsert);
  }

  console.log(`Seeded ${inserted.length} leads and ${followUpsToInsert.length} follow-ups successfully.`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
