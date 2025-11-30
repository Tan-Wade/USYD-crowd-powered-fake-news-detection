const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const safeDiv = (a, b, f = 0) => (b ? a / b : f);
const daysSince = (iso) => iso ? (Date.now() - new Date(iso).getTime()) / 86400000 : 0;
const minmax = (v, min = 0, max = 1, invert = false) => {
  if (!Number.isFinite(v)) return 0;
  const n = clamp((v - min) / Math.max(1e-9, max - min));
  return invert ? (1 - n) : n;
};


/**
 * Calculate botScore (0~1, higher means more likely a bot)
 * @param {Object} u   - { description, verified, created_at, is_default_profile_image, public_metrics:{followers_count,following_count} }
 * @param {Object} opt - { threshold:number }
 */
function detectBotFromProfile(u = {}, opt = {}) {
  const { threshold = 0.5 } = opt;


  const followers = u?.public_metrics?.followers_count || 0;
  const following = u?.public_metrics?.following_count || 0;
  const followRatio = safeDiv(followers, Math.max(1, following));


  const ageDays = daysSince(u?.created_at);
  const bioLen = (u?.description || '').trim().length;
  const verified = !!u?.verified;
  const isDefaultProfileImage = !!u?.is_default_profile_image;


  // Normalize features (higher score means more bot-like)
  const f_age = minmax(ageDays, 0, 3650, true); // newer account → higher
  const f_ratio = 1 - minmax(followRatio, 0, 2.5); // low follower ratio → higher
  const f_bio = 1 - minmax(bioLen, 0, 120); // short bio → higher
  const f_default = isDefaultProfileImage ? 1 : 0; // default avatar → higher
  const f_ver = verified ? 0 : 0.25; // unverified → slightly higher


  // Feature weights
  const w = { age: 0.28, ratio: 0.28, bio: 0.18, def: 0.16, ver: 0.10 };
  const score = w.age * f_age + w.ratio * f_ratio + w.bio * f_bio + w.def * f_default + w.ver * f_ver;


  const is_bot = score >= threshold;
  const flags = [];
  if (f_age > 0.7) flags.push('new_account');
  if (f_ratio > 0.7) flags.push('low_follow_ratio');
  if (f_bio > 0.7) flags.push('empty_bio');
  if (f_default > 0.5) flags.push('default_avatar');
  if (f_ver > 0.05) flags.push('unverified');


  return {
    is_bot,
    botScore: Number(score.toFixed(4)),
    threshold,
    features: {
      age_days: Math.round(ageDays),
      follow_ratio: Number(followRatio.toFixed(3)),
      bio_len: bioLen,
      is_default_profile_image: isDefaultProfileImage
    },
    flags
  };
}

const { CommenterService } = require('../services/user/commenterService');

/** Convert x_users document structure to detectBotFromProfile input */
function _toProfileFromXUser(xUser = {}) {
  const b = xUser.basic_info || {};
  const m = xUser.account_metrics || {};

  // Replace this if there is a more accurate default avatar boolean
  const isDefaultProfileImage = !b.profile_image_url;

  return {
    description: b.description || '',
    verified: !!b.verified,
    created_at: b.account_created_at || null, // expecting ISO string
    is_default_profile_image: isDefaultProfileImage,
    public_metrics: {
      followers_count: Number(m.followers_count || 0),
      following_count: Number(m.following_count || 0),
    },
  };
}

/**
 * Run detection for a single userId and write back to x_users/{userId}.bot_detection
 * @param {Object} dbService - must implement: getDocument(col,id), updateDocument(col,id,data,merge?), timestamp()
 * @param {string} userId
 * @param {Object} options   - passed through to detectBotFromProfile, e.g., { threshold: 0.5 }
 */
async function runBotDetectionForUser(dbService, userId, options = {}) {
  if (!dbService || !userId) throw new Error('runBotDetectionForUser: missing dbService or userId');

  const commenter = new CommenterService(dbService);

  // 1) 读取
  const xUser = await commenter.getCommenter(userId);
  if (!xUser) throw new Error(`x_users/${userId} not found`);

  // 2) 转换
  const profile = _toProfileFromXUser(xUser);

  // 3) 检测
  const result = detectBotFromProfile(profile, options);

  // 4) 写回
  const payload = {
    bot_detection: {
      is_bot: result.is_bot,
      botScore: result.botScore,
      threshold: result.threshold,
      features: result.features || {},
      flags: result.flags || [],
      checked_at: dbService.timestamp(),
    },
    updated_at: dbService.timestamp(),
  };

  await commenter.updateCommenter(userId, payload);
  return { user_id: userId, ...result };
}

/**
 * 批量检测（并发受控）
 * @param {Object} dbService
 * @param {string[]} userIds
 * @param {Object} options - { threshold?:number, concurrency?:number }
 */
async function runBotDetectionForUsers(dbService, userIds = [], options = {}) {
  if (!Array.isArray(userIds) || userIds.length === 0) return [];
  const concurrency = Math.max(1, Math.min(options.concurrency || 8, 32));
  const queue = [...userIds];
  const results = [];

  async function worker() {
    while (queue.length) {
      const uid = queue.shift();
      try {
        const r = await runBotDetectionForUser(dbService, uid, options);
        results.push({ user_id: uid, ok: true, is_bot: r.is_bot, botScore: r.botScore });
      } catch (err) {
        // 保证不中断批量
        // eslint-disable-next-line no-console
        console.error('[bot-detect] user failed:', uid, err && err.message || err);
        results.push({ user_id: uid, ok: false, error: String(err && err.message || err) });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, userIds.length) }, worker));
  return results;
}

// ---- output ----
module.exports = {
  detectBotFromProfile,
  runBotDetectionForUser,
  runBotDetectionForUsers,
};