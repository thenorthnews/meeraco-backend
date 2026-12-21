import XLSX from 'xlsx';
import connectDB from '../config/db.js';
import { Lead, User, Branch, FollowUp } from '../models/index.js';

const EXCEL_PATH =
  'C:/Users/Admin/.gemini/antigravity/brain/577a132d-830c-4567-9f57-f9ce9ff38a7f/.user_uploaded/media_1797844903486_8a17fd1a.xlsx';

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

  const wb = XLSX.readFile(EXCEL_PATH);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  const leadsToInsert = [];
  const followUpDates = [];
  let seq = 1;

  for (let i = 2; i < data.length; i++) {
    const r = data[i];
    const customerName = String(r[0] || '').trim();
    if (!customerName) continue;

    const lqd = String(r[11] || '').trim();
    const qt = String(r[8] || '').trim();
    const dateStr = lqd.endsWith('.12.26') ? lqd : (qt.endsWith('.12.26') ? qt : '');
    if (!dateStr) continue;

    const day = parseInt(dateStr.split('.')[0], 10);
    if (!Number.isFinite(day) || day < 1 || day > 22) continue;

    const rawStatus = String(r[17] || '').trim().toLowerCase();
    let priority = 'Warm';
    if (rawStatus === 'hot') priority = 'Hot';
    else if (rawStatus === 'cold') priority = 'Cold';

    const address = String(r[1] || '').trim();
    const place = String(r[2] || '').trim();
    const contactPerson = String(r[9] || '').trim();
    const phone = cleanPhone(r[10]);
    const followUpBy = String(r[13] || '').trim();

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

    followUpDates.push(parseExcelDate(r[12]));

    leadsToInsert.push({
      leadNumber,
      name: contactPerson || customerName,
      company: customerName,
      phone,
      city: place,
      state: place,
      siteLocation: address,
      source: 'Excel Import',
      priority,
      stage: 'New',
      status: 'Active',
      active: true,
      branchId: branch?._id || null,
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
