// global mock Firebase Admin
jest.mock('firebase-admin', () => ({
  initializeApp: jest.fn(),
  firestore: jest.fn(() => ({
    collection: jest.fn(),
    batch: jest.fn()
  })),
  auth: jest.fn()
}));

// global mock Firebase Functions
jest.mock('firebase-functions', () => ({
  config: jest.fn(() => ({
    openai: { api_key: 'test-api-key' },
    twitter: { api_key: 'test-twitter-key' }
  })),
  region: jest.fn(() => ({
    https: {
      onRequest: jest.fn()
    }
  }))
}));

// global test utilities
global.testUtils = {
  // create mock Firestore document snapshot
  createMockDocSnapshot: (data, exists = true) => ({
    exists,
    id: data?.id || 'mock-id',
    data: () => data,
    ref: { id: data?.id || 'mock-id' }
  }),

  // create mock query snapshot
  createMockQuerySnapshot: (docs) => ({
    empty: docs.length === 0,
    size: docs.length,
    docs: docs.map(doc => global.testUtils.createMockDocSnapshot(doc)),
    forEach: (callback) => docs.forEach(doc => 
      callback(global.testUtils.createMockDocSnapshot(doc))
    )
  }),

  // wait for Promise to complete
  waitForPromises: () => new Promise(resolve => setImmediate(resolve))
};

// set global timeout
jest.setTimeout(10000);