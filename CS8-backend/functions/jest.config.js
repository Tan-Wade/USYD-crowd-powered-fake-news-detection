module.exports = {
  // test environment
  testEnvironment: 'node',

  // test file matching pattern
  testMatch: [
    '**/__tests__/**/*.test.js',
    '**/?(*.)+(spec|test).js'
  ],

  // coverage collection
  collectCoverage: true,
  collectCoverageFrom: [
    'services/**/*.js',
    '!services/**/*.test.js',
    '!**/node_modules/**',
    '!**/vendor/**'
  ],

  // coverage threshold
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80
    }
  },

  // coverage report format
  coverageReporters: [
    'text',
    'text-summary',
    'html',
    'lcov'
  ],

  // coverage output directory
  coverageDirectory: 'coverage',

  // test timeout (milliseconds)
  testTimeout: 10000,

  // setup file to run before each test file
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],

  // clear mock calls and instances
  clearMocks: true,
  resetMocks: true,
  restoreMocks: true,

  // verbose output
  verbose: true,

  // module path mapping (if needed)
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1'
  },

  // transform ignore pattern
  transformIgnorePatterns: [
    'node_modules/(?!(firebase-admin)/)'
  ]
};