// utils/openaiLimiter.js
// Centralized rate limiting + retry wrapper for all OpenAI calls

const pLimit = require('p-limit');

// Simple token bucket style per-instance limiter:
// - limit concurrent in-flight requests
// - soft cap requests per interval with a moving reservoir

const MAX_CONCURRENT = Number(process.env.OPENAI_MAX_CONCURRENT || 2);
const MAX_REQUESTS_PER_MIN = Number(process.env.OPENAI_RPM || 30);
const INTERVAL_MS = 60_000; // 1 minute

// Concurrency limiter
const concurrentLimit = pLimit(Math.max(1, MAX_CONCURRENT));

// Reservoir limiter (per instance)
let reservoir = MAX_REQUESTS_PER_MIN;
let lastRefill = Date.now();
let pausedUntil = 0; // circuit breaker when hitting insufficient_quota

function refillReservoir() {
  const now = Date.now();
  if (now - lastRefill >= INTERVAL_MS) {
    reservoir = MAX_REQUESTS_PER_MIN;
    lastRefill = now;
  }
}

async function waitForReservoir() {
  // Simple wait loop; in practice this stays short because of concurrentLimit
  // and because functions instances are limited
  for (;;) {
    refillReservoir();
    if (reservoir > 0) {
      reservoir -= 1;
      return;
    }
    const waitMs = 500 + Math.floor(Math.random() * 300); // small jitter
    await new Promise(r => setTimeout(r, waitMs));
  }
}

function parseRetryAfterMs(err) {
  // Prefer Retry-After header if present
  try {
    const ra = err?.response?.headers?.['retry-after'] || err?.headers?.['retry-after'];
    if (!ra) return null;
    const n = Number(ra);
    if (!Number.isNaN(n)) return Math.max(0, n * 1000);
    // HTTP-date not handled; fallback to null
    return null;
  } catch (_) {
    return null;
  }
}

function isRetryable(err) {
  const status = err?.status || err?.response?.status;
  if (status === 429) return true;
  if (status >= 500 && status < 600) return true;
  // Network / transient
  const code = err?.code || '';
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH'].includes(code)) return true;
  return false;
}

function jitter(ms) {
  const delta = Math.floor(ms * 0.2);
  return ms + Math.floor(Math.random() * (delta + 1)) - Math.floor(delta / 2);
}

async function callWithRetry(fn, {
  maxRetries = Number(process.env.OPENAI_MAX_RETRIES || 4),
  baseDelayMs = Number(process.env.OPENAI_BASE_DELAY_MS || 800)
} = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      // Do not retry when account has no quota
      const errType = err?.error?.type || err?.type || err?.code;
      if (String(errType) === 'insufficient_quota') {
        pausedUntil = Date.now() + 10 * 60 * 1000; // pause 10 minutes
        throw err; // propagate immediately
      }
      attempt += 1;
      if (!isRetryable(err) || attempt > maxRetries) {
        throw err;
      }

      const retryAfter = parseRetryAfterMs(err);
      const backoff = retryAfter != null
        ? retryAfter
        : baseDelayMs * Math.pow(2, attempt - 1);
      const sleepMs = Math.min(20_000, jitter(backoff));

      // Helpful diagnostics for logs
      const status = err?.status || err?.response?.status;
      const remainReq = err?.response?.headers?.['x-ratelimit-remaining-requests'];
      const remainTok = err?.response?.headers?.['x-ratelimit-remaining-tokens'];
      console.warn(`[openaiLimiter] Retryable error (status=${status}, attempt=${attempt}/${maxRetries}, remainReq=${remainReq}, remainTok=${remainTok}). Sleeping ${sleepMs}ms`);

      await new Promise(r => setTimeout(r, sleepMs));
    }
  }
}

// Public wrapper: pass a thunk that performs the actual OpenAI call.
async function callOpenAI(thunk, opts = {}) {
  return await concurrentLimit(async () => {
    if (Date.now() < pausedUntil) {
      const ms = pausedUntil - Date.now();
      const e = new Error(`OpenAI temporarily paused due to insufficient_quota. Retry in ${Math.ceil(ms/1000)}s.`);
      e.code = 'insufficient_quota';
      throw e;
    }
    await waitForReservoir();
    return await callWithRetry(thunk, opts);
  });
}

module.exports = { callOpenAI };

// Expose internal status for diagnostics
function getLimiterStatus() {
  return {
    maxConcurrent: MAX_CONCURRENT,
    rpm: MAX_REQUESTS_PER_MIN,
    reservoir,
    lastRefill,
    pausedUntil,
    now: Date.now()
  };
}

module.exports.getLimiterStatus = getLimiterStatus;
