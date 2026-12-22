import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { User, Branch, Role } from '../models/index.js';

async function runSeed() {
  await connectDB();
  console.log('Connected to MongoDB');

  const roles = await Role.find({}).lean();
  const adminRole = roles.find(r => String(r.name || '').toLowerCase() === 'admin') || roles.find(r => String(r.name || '').toLowerCase().includes('admin'));
  const managerRole = roles.find(r => String(r.name || '').toLowerCase().includes('manager'));
  const execRole = roles.find(r => String(r.name || '').toLowerCase().includes('executive'));

  if (!adminRole || !managerRole || !execRole) {
    throw new Error(`Required roles not found in DB. Found: ${roles.map(r => r.name).join(', ')}`);
  }

  // Ensure Admin role has the exact 10 simplified permissions enabled
  const adminPerms = [
    'view_assigned_leads',
    'view_all_leads',
    'create_edit_leads',
    'reassign_leads',
    'approve_discounts',
    'manage_team',
    'export_reports',
    'manage_products',
    'manage_branches',
    'view_general'
  ];
  const adminSimplified = Object.fromEntries(adminPerms.map(k => [k, true]));
  await Role.updateOne(
    { _id: adminRole._id },
    { $set: { simplifiedPermissions: adminSimplified, permissionsList: adminPerms } }
  );

  // Remove all existing users and branches
  await User.deleteMany({});
  await Branch.deleteMany({});
  console.log('Cleared existing Users and Branches');

  // 1. Create Branches
  const branchDefs = [
    { name: 'DELHI', code: 'DEL', city: 'New Delhi', state: 'Delhi', address: 'FRIENDS COLONY EAST, MATHURA ROAD, NEW DELHI-110065', gstin: '07AAACM4551F2ZP', active: true },
    { name: 'JAGADHARI', code: 'JAG', city: 'Jagadhari', state: 'Haryana', address: '', gstin: '', active: true },
    { name: 'SONEPAT', code: 'SON', city: 'Sonepat', state: 'Haryana', address: '', gstin: '', active: true },
    { name: 'LUDHIANA', code: 'LUD', city: 'Ludhiana', state: 'Punjab', address: '188/5, SHERPUR BYEPASS, GT ROAD, LUDHIANA-141009', gstin: '03AAACM4551F1ZY', active: true },
    { name: 'AMRITSAR', code: 'AMR', city: 'Amritsar', state: 'Punjab', address: '', gstin: '', active: true },
    { name: 'JALANDHAR', code: 'JAL', city: 'Jalandhar', state: 'Punjab', address: '', gstin: '', active: true }
  ];

  const createdBranches = await Branch.insertMany(branchDefs);
  const branchByCode = Object.fromEntries(createdBranches.map(b => [b.code, b]));
  console.log(`Inserted ${createdBranches.length} branches`);

  // 2. Create Admin & Managers first so Executives can reference managerId
  const rohan = await User.create({
    name: 'MR ROHAN GUPTA',
    mobile: '9958206444',
    email: 'rohang@meeraco.net',
    roleId: adminRole._id,
    branchId: branchByCode.DEL._id,
    branchIds: [branchByCode.DEL._id],
    active: true
  });

  await User.create({
    name: 'ADMIN TEST',
    mobile: '9988188849',
    email: 'admin.test@meeraco.net',
    roleId: adminRole._id,
    branchId: branchByCode.DEL._id,
    branchIds: [branchByCode.DEL._id],
    active: true,
    isHidden: true
  });

  const amritanshu = await User.create({
    name: 'AMRITANSHU',
    mobile: '9693234689',
    email: 'marketing.del@meeraco.net',
    roleId: managerRole._id,
    branchId: branchByCode.DEL._id,
    branchIds: [branchByCode.DEL._id],
    managerId: rohan._id.toString(),
    active: true
  });

  const sanjeev = await User.create({
    name: 'SANJEEV ATWAL',
    mobile: '6283285967',
    email: 'sanjeev.atwal@meeraco.net',
    roleId: managerRole._id,
    branchId: branchByCode.JAG._id,
    branchIds: [branchByCode.JAG._id],
    managerId: rohan._id.toString(),
    active: true
  });

  const sumit = await User.create({
    name: 'SUMIT BHATNAGAR',
    mobile: '6239344648',
    email: 'sumit.bhatnagar@meeraco.net',
    roleId: managerRole._id,
    branchId: branchByCode.SON._id,
    branchIds: [branchByCode.SON._id],
    managerId: rohan._id.toString(),
    active: true
  });

  const anil = await User.create({
    name: 'MR. ANIL SETH',
    mobile: '9814052084',
    email: 'aseth@meeraco.net',
    roleId: managerRole._id,
    branchId: branchByCode.LUD._id,
    branchIds: [branchByCode.LUD._id],
    managerId: rohan._id.toString(),
    active: true
  });

  const ajay = await User.create({
    name: 'AJAY BHATIA',
    mobile: '7009883835',
    email: 'asr.sales@meeracco.net',
    roleId: managerRole._id,
    branchId: branchByCode.AMR._id,
    branchIds: [branchByCode.AMR._id],
    managerId: rohan._id.toString(),
    active: true
  });

  // 3. Create Executives
  await User.insertMany([
    {
      name: 'PRABHAKAR JHA',
      mobile: '9718954625',
      email: 'prabhakar.jha@meeraco.net',
      roleId: execRole._id,
      branchId: branchByCode.DEL._id,
      branchIds: [branchByCode.DEL._id],
      managerId: amritanshu._id.toString(),
      active: true
    },
    {
      name: 'RAM NIWAS',
      mobile: '9316393921',
      email: 'rniwas@meeraco.net',
      roleId: execRole._id,
      branchId: branchByCode.LUD._id,
      branchIds: [branchByCode.LUD._id],
      managerId: anil._id.toString(),
      active: true
    },
    {
      name: 'DEEPAK KUMAR GUPTA',
      mobile: '6284819378',
      email: 'deepak.gupta@meeraco.net',
      roleId: execRole._id,
      branchId: branchByCode.LUD._id,
      branchIds: [branchByCode.LUD._id],
      managerId: anil._id.toString(),
      active: true
    }
  ]);

  // 4. Link Branch managerId
  await Promise.all([
    Branch.findByIdAndUpdate(branchByCode.DEL._id, { $set: { managerId: amritanshu._id.toString() } }),
    Branch.findByIdAndUpdate(branchByCode.JAG._id, { $set: { managerId: sanjeev._id.toString() } }),
    Branch.findByIdAndUpdate(branchByCode.SON._id, { $set: { managerId: sumit._id.toString() } }),
    Branch.findByIdAndUpdate(branchByCode.LUD._id, { $set: { managerId: anil._id.toString() } }),
    Branch.findByIdAndUpdate(branchByCode.AMR._id, { $set: { managerId: ajay._id.toString() } })
  ]);

  console.log('Inserted 9 users and linked branch managers successfully!');
  await mongoose.disconnect();
}

runSeed().catch(err => {
  console.error('Seed failed:', err);
  process.exit(1);
});
