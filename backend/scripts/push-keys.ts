/**
 * npm run push:keys — prints a NEW VAPID key pair for backend/.env (P1
 * notifications design 3.2, 11.3). Generate it ONCE per installation and back
 * it up with the other secrets: a new pair invalidates every phone's
 * subscription (each phone must turn notifications on again). Never commit
 * the private key. node:crypto only.
 */
import { generateVapidKeys } from '../src/notifications/push/vapid.js';

const keys = generateVapidKeys();
console.log('# Phone notifications (VAPID). Put these in backend/.env only; never commit them.');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:replace-with-the-restaurant-contact@example.com');
