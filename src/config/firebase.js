import path from 'path';
import { createRequire } from 'module';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const require = createRequire(import.meta.url);
const serviceAccount = require(
  path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './firebase-service-account.json')
);

if (!getApps().length) {
  initializeApp({
    credential: cert(serviceAccount)
  });
}

export { getMessaging };
