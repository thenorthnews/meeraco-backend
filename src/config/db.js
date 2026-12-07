import mongoose from 'mongoose';

/**
 * 🍃 Simple & Clean MongoDB Connection using Mongoose
 */
export const connectDB = async () => {
  try {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017';
    const dbName = process.env.DB_NAME || 'meeraco_crm';

    const conn = await mongoose.connect(mongoUri, {
      dbName,
      serverSelectionTimeoutMS: 5000
    });

    console.log(`✅ MongoDB connected successfully: ${conn.connection.host}/${conn.connection.name}`);

    // Idempotent cleanup: migrate legacy deviceToken/platform into deviceTokens[] and unset old top-level keys
    try {
      const usersCol = conn.connection.collection('users');
      const legacyUsers = await usersCol.find({
        $or: [
          { deviceToken: { $exists: true } },
          { platform: { $exists: true } },
          { pushNotification: { $exists: true } }
        ]
      }).project({ _id: 1, deviceToken: 1, platform: 1, pushNotification: 1, deviceTokens: 1 }).toArray();

      for (const u of legacyUsers) {
        const legacyToken = typeof u.deviceToken === 'string' ? u.deviceToken.trim() : '';
        const existingTokens = Array.isArray(u.deviceTokens) ? u.deviceTokens : [];
        if (legacyToken && !existingTokens.some(e => e?.token === legacyToken)) {
          const rawPlat = String(u.platform || 'web').trim().toLowerCase();
          const plat = ['web', 'android', 'ios'].includes(rawPlat) ? rawPlat : 'web';
          await usersCol.updateOne(
            { _id: u._id },
            {
              $push: {
                deviceTokens: {
                  token: legacyToken,
                  platform: plat,
                  pushNotification: u.pushNotification !== false,
                  updatedAt: new Date()
                }
              },
              $unset: { deviceToken: '', platform: '', pushNotification: '' }
            }
          );
        } else {
          await usersCol.updateOne(
            { _id: u._id },
            { $unset: { deviceToken: '', platform: '', pushNotification: '' } }
          );
        }
      }
    } catch (cleanupErr) {
      console.warn('⚠️ Legacy deviceToken cleanup note:', cleanupErr.message);
    }

    return conn;
  } catch (error) {
    console.error(`❌ MongoDB connection error: ${error.message}`);
    process.exit(1);
  }
};

export default connectDB;
