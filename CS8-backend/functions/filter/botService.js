// /functions/filter/botService.js
// Purpose: perform bot detection for a single user and write the result to the specified collection's bot_detection field

const { detectBotFromProfile } = require('./robotDetect');                // same directory
const { DatabaseService } = require('../services/databaseService');       // parent /services

let dbService = null;

/**
   Initialize BotService
   @param {FirebaseFirestore.Firestore} firestoreInstance
 */
function initBotService(firestoreInstance) {
  dbService = new DatabaseService(firestoreInstance);
}

/**
  Perform bot detection for a single user and write back to the database
   @param {string} userId - document ID
   @param {object} profile - user profile data (including created_at / description / verified / public_metrics, etc.)
   @param {object} [options]
   @param {string} [options.collection] - target collection name, default to env USERS_COLLECTION or 'x_users'
   @param {number} [options.threshold]  - detection threshold, default 0.5
   @returns {Promise<object>} detection result { is_bot, botScore, flags, features, threshold }
 **/
async function analyzeAndStoreBot(userId, profile, options = {}) {
  if (!dbService) throw new Error('BotService not initialized, call initBotService() first');
  if (!userId || !profile) throw new Error('Missing userId or profile');

  const collection = options.collection || process.env.USERS_COLLECTION || 'commenters';
  const threshold  = typeof options.threshold === 'number' ? options.threshold : 0.5;

  const result = detectBotFromProfile(profile, { threshold });

  await dbService.updateDocument(collection, userId, {
    bot_detection: {
      is_bot: result.is_bot,
      botScore: result.botScore,
      // flags: result.flags || [],
      // features: result.features || {},
      // threshold: result.threshold,
      checked_at: dbService.timestamp()
    }
  });

  return result;
}

module.exports = { initBotService, analyzeAndStoreBot };
