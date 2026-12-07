import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { Product } from '../models/index.js';
import { OL_PRODUCTS } from './productsData.js';

async function seedProducts() {
  try {
    await connectDB();
    const deleted = await Product.deleteMany({});
    console.log(`Deleted ${deleted.deletedCount} old product(s)`);

    const created = await Product.insertMany(OL_PRODUCTS);
    console.log(`Seeded ${created.length} Leypower Meeraco OL products successfully`);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Product seed error:', err);
    process.exit(1);
  }
}

seedProducts();
