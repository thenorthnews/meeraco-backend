import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import { Product } from '../models/index.js';
import { OL_PRODUCTS } from './productsData.js';

async function seedProducts() {
  try {
    await connectDB();
    let updatedCount = 0;
    let createdCount = 0;

    for (const prod of OL_PRODUCTS) {
      const filter = prod.code
        ? { code: prod.code }
        : prod.sku
          ? { sku: prod.sku }
          : { name: prod.name };

      const existing = await Product.findOne(filter);
      if (existing) {
        await Product.updateOne({ _id: existing._id }, { $set: prod });
        updatedCount++;
      } else {
        await Product.create(prod);
        createdCount++;
      }
    }

    console.log(`Products synced: ${updatedCount} updated, ${createdCount} newly added (0 deleted).`);
    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('Product seed error:', err);
    process.exit(1);
  }
}

seedProducts();
