class DatabaseService {
  constructor(firestore) {
    this.db = firestore;
    this.FieldValue = require('firebase-admin/firestore').FieldValue;
    this.Timestamp = require('firebase-admin/firestore').Timestamp;
  }
  
  // === Basic CRUD operations ===
  
  async createDocument(collection, data, customId = null) {
    try {
      if (customId) {
        const docRef = this.db.collection(collection).doc(customId);
        await docRef.set(data);
        return customId;
      } else {
        const docRef = await this.db.collection(collection).add(data);
        return docRef.id;
      }
    } catch (error) {
      console.error(`Failed to create ${collection} document:`, error);
      throw error;
    }
  }
  
  async getDocument(collection, docId) {
    try {
      const doc = await this.db.collection(collection).doc(docId).get();
      return doc.exists ? { id: doc.id, ...doc.data() } : null;
    } catch (error) {
      console.error(`Failed to get ${collection} document:`, error);
      throw error;
    }
  }
  
  async updateDocument(collection, docId, data) {
    try {
      await this.db.collection(collection).doc(docId).update(data);
      return true;
    } catch (error) {
      console.error(`Failed to update ${collection} document:`, error);
      throw error;
    }
  }
  
  async deleteDocument(collection, docId) {
    try {
      await this.db.collection(collection).doc(docId).delete();
      return true;
    } catch (error) {
      console.error(`Failed to delete ${collection} document:`, error);
      throw error;
    }
  }
  
  async documentExists(collection, docId) {
    try {
      const doc = await this.db.collection(collection).doc(docId).get();
      return doc.exists;
    } catch (error) {
      console.error(`Failed to check ${collection} document existence:`, error);
      return false;
    }
  }
  
  // === Batch operations ===
  
  async getDocumentsBatch(collection, docIds) {
    try {
      const promises = docIds.map(id => this.getDocument(collection, id));
      const results = await Promise.all(promises);
      return results.filter(doc => doc !== null);
    } catch (error) {
      console.error(`Failed to get batch ${collection} documents:`, error);
      throw error;
    }
  }
  
  async createDocumentsBatch(collection, dataArray) {
    try {
      const batch = this.db.batch();
      const docIds = [];
      
      dataArray.forEach(data => {
        const docRef = this.db.collection(collection).doc();
        batch.set(docRef, data);
        docIds.push(docRef.id);
      });
      
      await batch.commit();
      return docIds;
    } catch (error) {
      console.error(`Failed to create batch ${collection} documents:`, error);
      throw error;
    }
  }
  
  // === Query operations ===
  
  async queryDocuments(collection, queryOptions) {
    try {
      let q = this.db.collection(collection);
      
      // Add query conditions
      if (queryOptions.conditions) {
        queryOptions.conditions.forEach(condition => {
          q = q.where(condition.field, condition.operator, condition.value);
        });
      }
      
      // Add sorting
      if (queryOptions.orderBy) {
        q = q.orderBy(queryOptions.orderBy.field, queryOptions.orderBy.direction);
        // q=query(q, orderBy(queryOptions.orderBy.field, queryOptions.orderBy.direction));
      }
      
      // Add pagination
      if (queryOptions.limit) {
        q = q.limit(queryOptions.limit);
      }
      if (queryOptions.offset) {
        q = q.offset(queryOptions.offset);
      }
      
      const snapshot = await q.get();
      const results = [];
      
      snapshot.forEach(doc => {
        results.push({ id: doc.id, ...doc.data() });
      });
      
      return results;
    } catch (error) {
      console.error(`Failed to query ${collection}:`, error);
      throw error;
    }
  }
  
  async countDocuments(collection, conditions = []) {
    try {
      let query = this.db.collection(collection);
      
      conditions.forEach(condition => {
        query = query.where(condition.field, condition.operator, condition.value);
      });
      
      const snapshot = await query.get();
      return snapshot.size;
    } catch (error) {
      console.error(`Failed to count ${collection} documents:`, error);
      throw error;
    }
  }
  
  // === Utility methods ===
  
  timestamp() {
    return this.FieldValue.serverTimestamp();
  }
  
  increment(value = 1) {
    return this.FieldValue.increment(value);
  }
}

exports.DatabaseService = DatabaseService;