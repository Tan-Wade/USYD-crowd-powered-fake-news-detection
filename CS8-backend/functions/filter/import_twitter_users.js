// /functions/filter/import_twitter_users.js
// Purpose: read TwiBot-20_sample.json, normalize fields, and write to Firestore /x_users/{id}
// The normalized profile is stored under basic_info for later use by run_backfill_bots.js --profilePath basic_info

const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

// === Config (modifiable) ===
const COLLECTION = process.env.USERS_COLLECTION || 'commenters';
const JSON_FILE  = process.env.SRC_JSON || path.join(__dirname, './TwiBot-20_sample.json');
const PAGE_SIZE  = Number(process.env.PAGE_SIZE || 400);

// Initialize Admin (local Emulator: set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080)
admin.initializeApp();
const db = admin.firestore();

// Normalize TwiBot-style profile to the required field names
function normalizeProfile(raw) {
  if (!raw) return null;

  // Common TwiBot fields (examples): id / id_str / screen_name / created_at / verified /
  // followers_count / friends_count / description / default_profile_image
  const followers = raw.followers_count ?? raw.public_metrics?.followers_count ?? 0;
  const following = raw.friends_count   ?? raw.public_metrics?.following_count ?? 0;

  return {
    id: raw.id_str || raw.id,                         // Unified id
    username: raw.screen_name || raw.username,        // Unified username
    created_at: raw.created_at || raw.account_created_at,
    description: raw.description || '',
    verified: !!raw.verified,
    is_default_profile_image:
      typeof raw.default_profile_image === 'boolean'
        ? raw.default_profile_image
        : !!raw.is_default_profile_image,
    public_metrics: {
      followers_count: Number(followers || 0),
      following_count: Number(following || 0),
    },
  };
}

async function run() {
  console.log('Loading JSON:', JSON_FILE);
  const raw = fs.readFileSync(JSON_FILE, 'utf-8');
  const arr = JSON.parse(raw);

  if (!Array.isArray(arr)) {
    throw new Error('JSON root is not an array; expected structure like [{ profile: {...}, ID: "..."}, ...]');
  }

  let scanned = 0, written = 0, skipped = 0, batchOps = 0;
  let batch = db.batch();

  for (const item of arr) {
    scanned++;
    // Support either {profile: {...}, ID: "..."} or direct user object
    const profileRaw = item.profile || item;
    const normalized = normalizeProfile(profileRaw);
    const userId = item.ID || normalized?.id || item.id || item.id_str;

    if (!userId || !normalized) {
      skipped++;
      continue;
    }

    // Write to /x_users/{userId} basic_info
    const ref = db.collection(COLLECTION).doc(String(userId));
    batch.set(ref, {
      basic_info: normalized,
      imported_at: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    batchOps++; written++;

    // Firestore batch write limit (<=500); use conservative 450
    if (batchOps >= 450) {
      await batch.commit();
      console.log('...batch committed (450 ops)');
      batch = db.batch();
      batchOps = 0;
    }
  }

  if (batchOps > 0) {
    await batch.commit();
    console.log(`...batch committed (${batchOps} ops)`);
  }

  console.log('=== IMPORT DONE ===', { scanned, written, skipped });
}

run().catch(e => {
  console.error(e);
  process.exit(1);
});
