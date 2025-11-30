// __tests__/databaseService.test.js

// Mock Firebase Admin at top of file
jest.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    serverTimestamp: jest.fn(() => 'MOCK_TIMESTAMP'),
    increment: jest.fn(val => ({ _increment: val }))
  },
  Timestamp: {
    now: jest.fn(() => ({ seconds: 1234567890, nanoseconds: 0 }))
  }
}));

const { DatabaseService } = require('../services/core/databaseService');

describe('DatabaseService', () => {
  let dbService;
  let mockFirestore;
  let mockCollection;
  let mockDoc;
  let mockQuery;
  let mockBatch;

  beforeEach(() => {
    mockDoc = {
      get: jest.fn(),
      set: jest.fn(),
      update: jest.fn(),
      delete: jest.fn()
    };

    mockQuery = {
      where: jest.fn(),
      orderBy: jest.fn(),
      limit: jest.fn(),
      offset: jest.fn(),
      get: jest.fn()
    };

    mockQuery.where.mockReturnValue(mockQuery);
    mockQuery.orderBy.mockReturnValue(mockQuery);
    mockQuery.limit.mockReturnValue(mockQuery);
    mockQuery.offset.mockReturnValue(mockQuery);

    mockCollection = {
      doc: jest.fn().mockReturnValue(mockDoc),
      add: jest.fn(),
      where: jest.fn().mockReturnValue(mockQuery)
    };

    // Ensure chainable methods work even without conditions by pointing collection methods to mockQuery
    mockCollection.orderBy = mockQuery.orderBy;
    mockCollection.limit = mockQuery.limit;
    mockCollection.offset = mockQuery.offset;
    mockCollection.get = mockQuery.get;

    mockBatch = {
      set: jest.fn(),
      commit: jest.fn()
    };

    mockFirestore = {
      collection: jest.fn().mockReturnValue(mockCollection),
      batch: jest.fn().mockReturnValue(mockBatch)
    };

    dbService = new DatabaseService(mockFirestore);
    // Ensure FieldValue mock implementations exist (clearAllMocks can affect them)
    if (dbService.FieldValue) {
      dbService.FieldValue.serverTimestamp.mockReturnValue('MOCK_TIMESTAMP');
      dbService.FieldValue.increment.mockImplementation(val => ({ _increment: val }));
    }
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ==================== Basic CRUD operation tests ====================

  describe('createDocument', () => {
    test('should create document with custom id', async () => {
      const testData = { name: 'Test', value: 123 };
      const customId = 'custom-id-123';

      mockDoc.set.mockResolvedValue();

      const result = await dbService.createDocument('testCollection', testData, customId);

      expect(mockFirestore.collection).toHaveBeenCalledWith('testCollection');
      expect(mockCollection.doc).toHaveBeenCalledWith(customId);
      expect(mockDoc.set).toHaveBeenCalledWith(testData);
      expect(result).toBe(customId);
    });

    test('should create document with auto generated id', async () => {
      const testData = { name: 'Test', value: 456 };
      const autoId = 'auto-generated-id';

      mockCollection.add.mockResolvedValue({ id: autoId });

      const result = await dbService.createDocument('testCollection', testData);

      expect(mockFirestore.collection).toHaveBeenCalledWith('testCollection');
      expect(mockCollection.add).toHaveBeenCalledWith(testData);
      expect(result).toBe(autoId);
    });

    test('should throw error when document creation fails', async () => {
      const testData = { name: 'Test' };
      const error = new Error('Database error');

      mockCollection.add.mockRejectedValue(error);

      await expect(dbService.createDocument('testCollection', testData))
        .rejects.toThrow(error);
    });

    test('should handle empty data object', async () => {
      const emptyData = {};
      mockCollection.add.mockResolvedValue({ id: 'test-id' });

      const result = await dbService.createDocument('testCollection', emptyData);

      expect(result).toBe('test-id');
      expect(mockCollection.add).toHaveBeenCalledWith(emptyData);
    });
  });

  describe('getDocument', () => {
    test('should fetch existing document successfully', async () => {
      const docId = 'doc-123';
      const docData = { name: 'Test', value: 789 };

      mockDoc.get.mockResolvedValue({
        exists: true,
        id: docId,
        data: () => docData
      });

      const result = await dbService.getDocument('testCollection', docId);

      expect(mockFirestore.collection).toHaveBeenCalledWith('testCollection');
      expect(mockCollection.doc).toHaveBeenCalledWith(docId);
      expect(result).toEqual({ id: docId, ...docData });
    });

    test('should return null when document does not exist', async () => {
      mockDoc.get.mockResolvedValue({ exists: false });

      const result = await dbService.getDocument('testCollection', 'nonexistent-id');

      expect(result).toBeNull();
    });

    test('should throw error when get document fails', async () => {
      const error = new Error('Network error');
      mockDoc.get.mockRejectedValue(error);

      await expect(dbService.getDocument('testCollection', 'doc-123'))
        .rejects.toThrow(error);
    });
  });

  describe('updateDocument', () => {
    test('should update document successfully', async () => {
      const docId = 'doc-123';
      const updateData = { value: 999 };

      mockDoc.update.mockResolvedValue();

      const result = await dbService.updateDocument('testCollection', docId, updateData);

      expect(mockFirestore.collection).toHaveBeenCalledWith('testCollection');
      expect(mockCollection.doc).toHaveBeenCalledWith(docId);
      expect(mockDoc.update).toHaveBeenCalledWith(updateData);
      expect(result).toBe(true);
    });

    test('should throw error when updating non existent document', async () => {
      const error = new Error('Document not found');
      mockDoc.update.mockRejectedValue(error);

      await expect(dbService.updateDocument('testCollection', 'nonexistent', {}))
        .rejects.toThrow(error);
    });

    test('should handle partial field updates', async () => {
      const partialUpdate = { field1: 'new value' };
      mockDoc.update.mockResolvedValue();

      await dbService.updateDocument('testCollection', 'doc-123', partialUpdate);

      expect(mockDoc.update).toHaveBeenCalledWith(partialUpdate);
    });
  });

  describe('deleteDocument', () => {
    test('should delete document successfully', async () => {
      const docId = 'doc-to-delete';

      mockDoc.delete.mockResolvedValue();

      const result = await dbService.deleteDocument('testCollection', docId);

      expect(mockFirestore.collection).toHaveBeenCalledWith('testCollection');
      expect(mockCollection.doc).toHaveBeenCalledWith(docId);
      expect(mockDoc.delete).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    test('should throw error when delete fails', async () => {
      const error = new Error('Delete failed');
      mockDoc.delete.mockRejectedValue(error);

      await expect(dbService.deleteDocument('testCollection', 'doc-123'))
        .rejects.toThrow(error);
    });
  });

  describe('documentExists', () => {
    test('should return true for existing document', async () => {
      mockDoc.get.mockResolvedValue({ exists: true });

      const result = await dbService.documentExists('testCollection', 'existing-doc');

      expect(result).toBe(true);
    });

    test('should return false for non existent document', async () => {
      mockDoc.get.mockResolvedValue({ exists: false });

      const result = await dbService.documentExists('testCollection', 'nonexistent-doc');

      expect(result).toBe(false);
    });

    test('should return false when existence check fails', async () => {
      mockDoc.get.mockRejectedValue(new Error('Network error'));

      const result = await dbService.documentExists('testCollection', 'doc-123');

      expect(result).toBe(false);
    });
  });

  // ==================== Batch operation tests ====================

  describe('getDocumentsBatch', () => {
    test('should retrieve multiple documents in batch', async () => {
      const docIds = ['doc1', 'doc2', 'doc3'];
      const mockDocs = [
        { id: 'doc1', name: 'Doc 1' },
        { id: 'doc2', name: 'Doc 2' },
        { id: 'doc3', name: 'Doc 3' }
      ];

      jest.spyOn(dbService, 'getDocument')
        .mockResolvedValueOnce(mockDocs[0])
        .mockResolvedValueOnce(mockDocs[1])
        .mockResolvedValueOnce(mockDocs[2]);

      const result = await dbService.getDocumentsBatch('testCollection', docIds);

      expect(result).toEqual(mockDocs);
      expect(dbService.getDocument).toHaveBeenCalledTimes(3);
    });

    test('should filter out missing documents', async () => {
      const docIds = ['doc1', 'doc2', 'doc3'];

      jest.spyOn(dbService, 'getDocument')
        .mockResolvedValueOnce({ id: 'doc1', name: 'Doc 1' })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'doc3', name: 'Doc 3' });

      const result = await dbService.getDocumentsBatch('testCollection', docIds);

      expect(result).toHaveLength(2);
      expect(result).toEqual([
        { id: 'doc1', name: 'Doc 1' },
        { id: 'doc3', name: 'Doc 3' }
      ]);
    });

    test('should return empty array for empty input', async () => {
      const result = await dbService.getDocumentsBatch('testCollection', []);

      expect(result).toEqual([]);
    });
  });

  describe('createDocumentsBatch', () => {
    test('should create documents in batch successfully', async () => {
      const dataArray = [
        { name: 'Doc 1' },
        { name: 'Doc 2' },
        { name: 'Doc 3' }
      ];

      const mockDocRefs = [
        { id: 'id1' },
        { id: 'id2' },
        { id: 'id3' }
      ];

      let callCount = 0;
      mockCollection.doc.mockImplementation(() => mockDocRefs[callCount++]);
      mockBatch.commit.mockResolvedValue();

      const result = await dbService.createDocumentsBatch('testCollection', dataArray);

      expect(result).toEqual(['id1', 'id2', 'id3']);
      expect(mockBatch.set).toHaveBeenCalledTimes(3);
      expect(mockBatch.commit).toHaveBeenCalled();
    });

    test('should throw error when batch creation fails', async () => {
      const dataArray = [{ name: 'Doc 1' }];
      const error = new Error('Batch write failed');

      mockBatch.commit.mockRejectedValue(error);

      await expect(dbService.createDocumentsBatch('testCollection', dataArray))
        .rejects.toThrow(error);
    });

    test('should handle empty array successfully', async () => {
      mockBatch.commit.mockResolvedValue();

      const result = await dbService.createDocumentsBatch('testCollection', []);

      expect(result).toEqual([]);
      expect(mockBatch.set).not.toHaveBeenCalled();
    });
  });

  // ==================== Query operation tests ====================

  describe('queryDocuments', () => {
    test('should execute query with conditions', async () => {
      const queryOptions = {
        conditions: [
          { field: 'status', operator: '==', value: 'active' },
          { field: 'count', operator: '>', value: 10 }
        ]
      };

      const mockSnapshot = {
        forEach: jest.fn(callback => {
          callback({ id: 'doc1', data: () => ({ name: 'Doc 1' }) });
          callback({ id: 'doc2', data: () => ({ name: 'Doc 2' }) });
        })
      };

      mockQuery.get.mockResolvedValue(mockSnapshot);

      const result = await dbService.queryDocuments('testCollection', queryOptions);

      // Verify first condition added via collection.where
      expect(mockCollection.where).toHaveBeenCalledWith('status', '==', 'active');
      // Verify second condition added via query.where
      expect(mockQuery.where).toHaveBeenCalledWith('count', '>', 10);
      expect(result).toHaveLength(2);
    });

    test('should execute query with ordering', async () => {
      const queryOptions = {
        orderBy: { field: 'created_at', direction: 'desc' }
      };

      const mockSnapshot = { forEach: jest.fn() };
      mockQuery.get.mockResolvedValue(mockSnapshot);

      await dbService.queryDocuments('testCollection', queryOptions);

      expect(mockQuery.orderBy).toHaveBeenCalledWith('created_at', 'desc');
      expect(mockQuery.get).toHaveBeenCalled();
    });

    test('should execute query with pagination', async () => {
      const queryOptions = {
        limit: 10,
        offset: 20
      };

      const mockSnapshot = { forEach: jest.fn() };
      mockQuery.get.mockResolvedValue(mockSnapshot);

      await dbService.queryDocuments('testCollection', queryOptions);

      expect(mockQuery.limit).toHaveBeenCalledWith(10);
      expect(mockQuery.offset).toHaveBeenCalledWith(20);
      expect(mockQuery.get).toHaveBeenCalled();
    });

    test('should execute combined query', async () => {
      const queryOptions = {
        conditions: [{ field: 'type', operator: '==', value: 'test' }],
        orderBy: { field: 'date', direction: 'asc' },
        limit: 5
      };

      const mockSnapshot = { forEach: jest.fn() };
      mockQuery.get.mockResolvedValue(mockSnapshot);

      await dbService.queryDocuments('testCollection', queryOptions);

      expect(mockCollection.where).toHaveBeenCalledWith('type', '==', 'test');
      expect(mockQuery.orderBy).toHaveBeenCalledWith('date', 'asc');
      expect(mockQuery.limit).toHaveBeenCalledWith(5);
    });

    test('should throw error when query fails', async () => {
      const error = new Error('Query failed');
      mockQuery.get.mockRejectedValue(error);

      await expect(dbService.queryDocuments('testCollection', {}))
        .rejects.toThrow('Query failed');
    });
  });

  describe('countDocuments', () => {
    test('should count documents correctly', async () => {
      const conditions = [{ field: 'status', operator: '==', value: 'active' }];

      mockQuery.get.mockResolvedValue({ size: 42 });

      const result = await dbService.countDocuments('testCollection', conditions);

      expect(result).toBe(42);
      expect(mockCollection.where).toHaveBeenCalledWith('status', '==', 'active');
    });

    test('should count all documents when no conditions provided', async () => {
      mockQuery.get.mockResolvedValue({ size: 100 });

      const result = await dbService.countDocuments('testCollection', []);

      expect(result).toBe(100);
      expect(mockQuery.get).toHaveBeenCalled();
    });

    test('should throw error when count fails', async () => {
      const error = new Error('Count failed');
      mockQuery.get.mockRejectedValue(error);

      await expect(dbService.countDocuments('testCollection', []))
        .rejects.toThrow('Count failed');
    });
  });

  // ==================== Utility method tests ====================

  describe('timestamp', () => {
    test('should return server timestamp', () => {
      const result = dbService.timestamp();

      expect(result).toBe('MOCK_TIMESTAMP');
    });
  });

  describe('increment', () => {
    test('should return increment value (default 1)', () => {
      const result = dbService.increment();

      expect(result).toEqual({ _increment: 1 });
    });

    test('should return custom increment value', () => {
      const result = dbService.increment(5);

      expect(result).toEqual({ _increment: 5 });
    });

    test('should support negative increments (decrement)', () => {
      const result = dbService.increment(-3);

      expect(result).toEqual({ _increment: -3 });
    });
  });

  // ==================== Integration test scenarios ====================

  describe('integration scenarios', () => {
    test('full CRUD lifecycle', async () => {
      const testData = { name: 'Test Doc', value: 123 };
      const docId = 'test-doc-id';

      // Create
      mockCollection.add.mockResolvedValue({ id: docId });
      const createResult = await dbService.createDocument('testCollection', testData);
      expect(createResult).toBe(docId);

      // Read
      mockDoc.get.mockResolvedValue({
        exists: true,
        id: docId,
        data: () => testData
      });
      const getResult = await dbService.getDocument('testCollection', docId);
      expect(getResult).toEqual({ id: docId, ...testData });

      // Update
      mockDoc.update.mockResolvedValue();
      const updateResult = await dbService.updateDocument('testCollection', docId, { value: 456 });
      expect(updateResult).toBe(true);

      // Delete
      mockDoc.delete.mockResolvedValue();
      const deleteResult = await dbService.deleteDocument('testCollection', docId);
      expect(deleteResult).toBe(true);
    });

    test('batch operations with query', async () => {
      // Batch create
      const dataArray = Array.from({ length: 3 }, (_, i) => ({ name: `Doc ${i}` }));
      mockBatch.commit.mockResolvedValue();
      mockCollection.doc.mockImplementation(() => ({ id: `id-${Math.random()}` }));

      await dbService.createDocumentsBatch('testCollection', dataArray);

      // Query created documents
      const mockSnapshot = {
        forEach: jest.fn(callback => {
          dataArray.forEach((data, i) => {
            callback({ id: `id-${i}`, data: () => data });
          });
        })
      };
      mockQuery.get.mockResolvedValue(mockSnapshot);

      const queryResult = await dbService.queryDocuments('testCollection', {
        conditions: [{ field: 'name', operator: '!=', value: null }]
      });

      expect(queryResult).toHaveLength(3);
    });
  });
});