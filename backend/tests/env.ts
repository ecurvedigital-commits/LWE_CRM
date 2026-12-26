// Test-only configuration. Points at the dedicated lwe_crm_test database.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://lwe:lwe_dev_password@localhost:5432/lwe_crm_test?schema=public";
process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789abcdef0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789abcdef012345678";
process.env.CREDENTIALS_ENCRYPTION_KEY = "a".repeat(64);
process.env.META_APP_SECRET = "test-meta-app-secret";
process.env.META_WEBHOOK_VERIFY_TOKEN = "test-verify-token";
process.env.AI_REPLY_WAIT_SECONDS = "0";
process.env.GOOGLE_ADS_WEBHOOK_KEY = "test-google-key";
process.env.UPLOAD_DIR = "./uploads-test";
