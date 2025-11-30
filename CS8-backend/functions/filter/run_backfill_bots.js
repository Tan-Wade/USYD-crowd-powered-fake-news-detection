// /functions/filter/run_backfill_bots.js
// Purpose: backfill bot_detection for user documents in the database (direct DB operations, no frontend)
//
// Usage:
// Local Emulator:
//   firebase emulators:start --only firestore --project demo-test
//   export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
//   node functions/filter/run_backfill_bots.js --collection x_users --profilePath basic_info --dryRun true
//
// Production project (service account):
//   export GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccount.json
//   node functions/filter/run_backfill_bots.js --collection x_users --profilePath basic_info --onlyMissing true
//
// Optional arguments:
//   --collection       target collection name (defaults to env.USERS_COLLECTION or 'x_users')
//   --profilePath      field path for reading profile (default 'basic_info'; for tw_users use 'profile')
//   --threshold        detection threshold (default 0.5)
//   --pageSize         number of documents per page (default 400)
//   --dryRun           log only without writing (true/false, default false)
//   --onlyMissing      process only documents without prior detection (true/false, default false)
//   --onlyStaleDays    process only documents older than N days (number, default 0 = disabled)
//

const admin = require('firebase-admin');
const path = require('path');

const DEFAULTS = {
  collection: process.env.USERS_COLLECTION || 'commenters',
  profilePath: process.env.BOT_PROFILE_PATH || 'basic_info',
  threshold: Number(process.env.BOT_THRESHOLD || 0.5),
  pageSize: Number(process.env.BOT_PAGE_SIZE || 400),
  dryRun: String(process.env.DRY_RUN || 'false') === 'true',
  onlyMissing: String(process.env.ONLY_MISSING || 'false') === 'true',
  onlyStaleDays: Number(process.env.ONLY_STALE_DAYS || 0),
};

function getArg(flag, fallback) {
  const ix = process.argv.indexOf(flag);
  return ix >= 0 && process.argv[ix + 1] != null ? process.argv[ix + 1] : fallback;
}
function toBool(v) {
  return ['1', 'true', 'yes'].includes(String(v).toLowerCase());
}

const COLLECTION     = getArg('--collection',  DEFAULTS.collection);
const PROFILE_PATH   = getArg('--profilePath', DEFAULTS.profilePath);
const THRESHOLD      = Number(getArg('--threshold', DEFAULTS.threshold));
const PAGE_SIZE      = Number(getArg('--pageSize',  DEFAULTS.pageSize));
const DRY_RUN        = toBool(getArg('--dryRun', DEFAULTS.dryRun));
const ONLY_MISSING   = toBool(getArg('--onlyMissing', DEFAULTS.onlyMissing));
const ONLY_STALE_D   = Number(getArg('--onlyStaleDays', DEFAULTS.onlyStaleDays));

// Initialize Admin (works for local emulator and production)
admin.initializeApp();
const db = admin.firestore();

// Use the same detection logic as in the same directory
const { detectBotFromProfile } = require(path.join(__dirname, './robotDetect'));

function getByPath(obj, p) {
  if (!p) return obj;
  return p.split('.').reduce((o, k) => (o && o[k] != null ? o[k] : undefined), obj);
}

async function* paginate(colRef, pageSize) {
  let query = colRef.orderBy(admin.firestore.FieldPath.documentId()).limit(pageSize);
  let snap = await query.get();
  while (!snap.empty) {
    yield snap.docs;
    const last = snap.docs[snap.docs.length - 1];
    snap = await colRef
      .orderBy(admin.firestore.FieldPath.documentId())
      .startAfter(last.id)
      .limit(pageSize)
      .get();
  }
}

async function run() {
  console.log('=== Backfill Bots Start ===');
  console.log({
    collection: COLLECTION,
    profilePath: PROFILE_PATH,
    threshold: THRESHOLD,
    pageSize: PAGE_SIZE,
    dryRun: DRY_RUN,
    onlyMissing: ONLY_MISSING,
    onlyStaleDays: ONLY_STALE_D,
    emulator: !!process.env.FIRESTORE_EMULATOR_HOST
  });

  const col = db.collection(COLLECTION);
  let scanned = 0, updated = 0, skipped = 0, errored = 0;

  for await (const docs of paginate(col, PAGE_SIZE)) {
    let batch = db.batch();
    let ops = 0;

    for (const d of docs) {
      scanned++;
      const data = d.data() || {};
      const profile = PROFILE_PATH ? getByPath(data, PROFILE_PATH) : data;

      // Skip conditions: profile is severely incomplete
      const hasAny =
        profile &&
        (profile.id || profile.id_str || profile.username || profile.created_at || profile.public_metrics);
      if (!hasAny) { skipped++; continue; }

      // Skip conditions: only process documents that have not been detected
      const already = data.bot_detection?.checked_at;
      if (ONLY_MISSING && already) { skipped++; continue; }

      // Skip conditions: only process documents that have not been updated in N days
      if (ONLY_STALE_D > 0 && already?.toDate) {
        const days = (Date.now() - already.toDate().getTime()) / 86400000;
        if (days < ONLY_STALE_D) { skipped++; continue; }
      }

      // Perform detection
      let result;
      try {
        result = detectBotFromProfile(profile, { threshold: THRESHOLD });
      } catch (e) {
        console.error(`[ERROR detect] doc=${d.id}: ${e.message}`);
        errored++;
        continue;
      }

      if (DRY_RUN) {
        console.log(`DRY doc=${d.id} is_bot=${result.is_bot} score=${result.botScore}`);
        updated++;
      } else {
        batch.set(d.ref, {
          bot_detection: {
            is_bot: result.is_bot,
            botScore: result.botScore,
            // flags: result.flags || [],
            // features: result.features || {},
            // threshold: result.threshold,
            checked_at: admin.firestore.FieldValue.serverTimestamp()
          }
        }, { merge: true });
        ops++;
        updated++;

        // Firestore batch write limit (<=500); use conservative 450
        if (ops >= 450) {
          await batch.commit();
          console.log('...batch committed (450 ops)');
          batch = db.batch();
          ops = 0;
        }
      }
    }

    if (!DRY_RUN && ops > 0) {
      await batch.commit();
      console.log(`...batch committed (${ops} ops)`);
    }

    console.log(`Page done | scanned=${scanned} updated=${updated} skipped=${skipped} errored=${errored}`);
  }

  console.log('=== Backfill Bots DONE ===', { scanned, updated, skipped, errored });
}

run().catch(e => {
  console.error(e);
  process.exit(1);
});
