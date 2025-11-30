const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}


/**
 * Firestore cache helper
 * Provides a simple key-value cache with TTL support
 */
class FirestoreCache {
  /**
   * @param {string} collectionName - Firestore collection name
   * @param {number} defaultTTL - default TTL in seconds
   */
  constructor(collectionName = 'tweetCache', defaultTTL = 7200) {
    this.cache = admin.firestore().collection(collectionName);
    this.defaultTTL = defaultTTL; // defaults to 2 hours
    this.collectionName = collectionName;
  }

  /**
   * Generate cache key
   * @param {string} prefix - prefix (e.g. 'tweet_analysis')
   * @param {...string} params - parameter list
   * @returns {string} cache key (e.g. 'tweet_analysis:123456')
   */
  generateKey(prefix, ...params) {
    return `${prefix}:${params.join(':')}`;
  }

  /**
   * Retrieve a cached value
   * @param {string} key - cache key
   * @returns {Promise<any|null>} cached value or null if missing/expired
   */
  async get(key) {
    try {
      const doc = await this.cache.doc(key).get();
      
      if (!doc.exists) {
        return null;
      }

      const data = doc.data();
      const now = Date.now();

      // Expiration check
      if (data.expiresAt && data.expiresAt < now) {
        // Remove expired data asynchronously without blocking return
        this.cache.doc(key).delete().catch(err => 
          console.error(`[Cache] Failed to delete expired cache (${key}):`, err.message)
        );
        return null;
      }

      console.log(`[Cache] ✅ Cache hit: ${key}`);
      return data.value;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to get cache (${key}):`, error.message);
      return null; // cache failures should not break main flow
    }
  }

  /**
   * Set cache value
   * @param {string} key - cache key
   * @param {any} value - cache value
   * @param {number} ttl - TTL in seconds (defaults to defaultTTL)
   * @returns {Promise<boolean>} true if successful
   */
  async set(key, value, ttl = this.defaultTTL) {
    try {
      const now = Date.now();
      const expiresAt = now + (ttl * 1000);
      
      await this.cache.doc(key).set({
        value,
        expiresAt,
        createdAt: now,
        updatedAt: now
      });

      console.log(`[Cache] 💾 Cache set: ${key}, TTL: ${ttl}s, expires at: ${new Date(expiresAt).toISOString()}`);
      return true;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to set cache (${key}):`, error.message);
      return false;
    }
  }

  /**
   * Delete a cache entry
   * @param {string} key - cache key
   * @returns {Promise<boolean>} true if successful
   */
  async delete(key) {
    try {
      await this.cache.doc(key).delete();
      console.log(`[Cache] 🗑️  Cache deleted: ${key}`);
      return true;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to delete cache (${key}):`, error.message);
      return false;
    }
  }

  /**
   * Get-or-set cache helper
   * If cache exists and is valid, return it; otherwise fetch and cache it
   *
   * @param {string} key - cache key
   * @param {Function} fetchFn - async data fetcher
   * @param {number} ttl - TTL in seconds
   * @returns {Promise<any>} data value
   */
  async getOrSet(key, fetchFn, ttl = this.defaultTTL) {
    // 1. Try reading from cache
    const cached = await this.get(key);
    if (cached !== null) {
      return cached;
    }

    // 2. Cache miss, fetch data
    console.log(`[Cache] ⚠️  Cache miss: ${key}, fetching data...`);
    const value = await fetchFn();

    // 3. Set cache asynchronously without blocking return
    this.set(key, value, ttl).catch(err => 
      console.error(`[Cache] Failed to set cache in background (${key}):`, err.message)
    );

    return value;
  }

  /**
   * Remove expired cache entries
   * Recommended to run via scheduled job
   *
   * @returns {Promise<number>} number of entries removed
   */
  async cleanExpired() {
    try {
      const now = Date.now();
      const snapshot = await this.cache
        .where('expiresAt', '<', now)
        .limit(500) // clean up to 500 entries per run to avoid timeout
        .get();

      if (snapshot.empty) {
        console.log(`[Cache] ✨ No expired cache entries to clean (${this.collectionName})`);
        return 0;
      }

      // Use batch delete for efficiency
      const batch = admin.firestore().batch();
      snapshot.docs.forEach(doc => batch.delete(doc.ref));
      
      await batch.commit();
      console.log(`[Cache] 🧹 Cleaned ${snapshot.size} expired cache entries (${this.collectionName})`);
      return snapshot.size;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to clean expired cache:`, error.message);
      return 0;
    }
  }

  /**
   * Delete cache entries by key prefix
   *
   * @param {string} prefix - key prefix
   * @returns {Promise<number>} number of deleted entries
   */
  async deleteByPrefix(prefix) {
    try {
      // Firestore doesn't support wildcard queries; use range query
      const snapshot = await this.cache
        .where(admin.firestore.FieldPath.documentId(), '>=', prefix)
        .where(admin.firestore.FieldPath.documentId(), '<', prefix + '\uf8ff')
        .limit(500)
        .get();

      if (snapshot.empty) {
        console.log(`[Cache] ✨ No cache entries matched prefix: ${prefix}`);
        return 0;
      }

      const batch = admin.firestore().batch();
      snapshot.docs.forEach(doc => batch.delete(doc.ref));
      
      await batch.commit();
      console.log(`[Cache] 🗑️  Batch deleted cache entries: ${prefix}*, count: ${snapshot.size}`);
      return snapshot.size;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to batch delete cache (${prefix}):`, error.message);
      return 0;
    }
  }

  /**
   * Retrieve cache statistics
   * @returns {Promise<Object>} statistics
   */
  async getStats() {
    try {
      const snapshot = await this.cache.limit(1000).get();
      const now = Date.now();
      
      let total = snapshot.size;
      let expired = 0;
      let active = 0;

      snapshot.docs.forEach(doc => {
        const data = doc.data();
        if (data.expiresAt < now) {
          expired++;
        } else {
          active++;
        }
      });

      const stats = {
        total,
        active,
        expired,
        collection: this.collectionName
      };

      console.log(`[Cache] 📊 Cache stats:`, stats);
      return stats;
    } catch (error) {
      console.error(`[Cache] ❌ Failed to get cache stats:`, error.message);
      return null;
    }
  }
}

// Create global singleton instance
// Default configuration: collection 'tweetCache', TTL 7200 seconds (2 hours)
const cacheInstance = new FirestoreCache('tweetCache', 7200);

// Exports
module.exports = {
  FirestoreCache,  // class for custom instances
  cache: cacheInstance  // default instance for direct use
};

// Usage examples:
// 
// 1. Basic usage
// const { cache } = require('./cache');
// const result = await cache.getOrSet('my_key', async () => {
//   return await fetchData();
// });
//
// 2. Custom TTL
// const result = await cache.getOrSet('my_key', fetchData, 3600); // 1 hour
//
// 3. Manual operations
// await cache.set('key', 'value', 1800);
// const value = await cache.get('key');
// await cache.delete('key');
//
// 4. Cleanup
// await cache.cleanExpired();
// await cache.deleteByPrefix('tweet_');
//
// 5. Stats
// const stats = await cache.getStats();