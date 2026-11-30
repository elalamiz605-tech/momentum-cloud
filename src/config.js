// Configuration from environment variables, with safe defaults for development.
const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  databaseUrl: env.DATABASE_URL || '',
  pgliteDir: env.PGLITE_DIR || './.pglite',
  // The official app origins are always allowed; CORS_ORIGINS adds more (staging, local ports).
  corsOrigins: [...new Set(['https://momentum-habits.com', 'https://www.momentum-habits.com', 'https://elalamiz605-tech.github.io',
    ...(env.CORS_ORIGINS || 'http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500').split(',').map((s) => s.trim()).filter(Boolean)])],
  sessionDays: Number(env.SESSION_DAYS || 30),
  maxStateBytes: Number(env.MAX_STATE_BYTES || 2 * 1024 * 1024), // 2 MB of habits is a very long life
  isProduction: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
};
