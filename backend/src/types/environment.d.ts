declare namespace NodeJS {
  interface ProcessEnv {
    // Server settings
    readonly PORT?: string;
    readonly JSON_PAYLOAD_LIMIT?: string;
    readonly JEST_WORKER_ID?: string;
    readonly NODE_ENV?: 'development' | 'production' | 'test';
    readonly LOOPBACK_URL?: string;
    readonly LOG_LEVEL?: string;
    readonly JOB_LOCAL_CONCURRENCY?: string;
    readonly JOB_GROUP_CONCURRENCY?: string;
    readonly CORS_ORIGINS?: string;
    readonly EXPORT_BATCH_SIZE?: string;
    readonly EXPORT_XLSX_MAX_RECORDS?: string;
    readonly EXPORT_LIMITS_CHECK_TIMEOUT_MS?: string;
    readonly ACCOUNT_DELETION_TIMEOUT_MS?: string;
    // Postgres connection env vars
    readonly POSTGRES_HOST?: string;
    readonly POSTGRES_PORT?: string;
    readonly POSTGRES_DB?: string;
    readonly POSTGRES_USER?: string;
    readonly POSTGRES_PASSWORD?: string;
    readonly POSTGRES_SCHEMA?: string;
    readonly POSTGRES_AWS_REGION?: string;
    // Auth settings
    readonly SUPER_ADMIN_PASSWORD_HASH?: string;
    readonly DATA_ADMIN_PASSWORD_HASH?: string;
    readonly SELF_SIGNING_SECRET?: string;
    readonly ENTITLEMENTS_ENDPOINT?: string;
    readonly ENTITLEMENTS_CACHE_TTL_MS?: string;
    // Plugin tokens (docs/adr/0065)
    readonly PLUGIN_TOKEN_SECRET?: string;
    readonly CORE_PUBLIC_URL?: string;
    readonly PLUGIN_TOKEN_ADMIN_PLUGINS?: string;
    // OIDC settings
    readonly OIDC_JWKS_URL?: string;
    readonly OIDC_AUTHORITY?: string;
    readonly OIDC_CLIENT_ID?: string;
    readonly OIDC_REDIRECT_URI?: string;
    readonly OIDC_POST_LOGOUT_REDIRECT_URI?: string;
    readonly OIDC_SILENT_REDIRECT_URI?: string;
    readonly OIDC_SCOPE?: string;
    readonly OIDC_ISSUER?: string;
    readonly OIDC_AUDIENCE?: string;
    // Where the frontend is served: its own two variables (docs/adr/0084)
    readonly APP_BASE_URL?: string;
    readonly APP_BASE_PATH?: string;
    // Email settings
    readonly SMTP_HOST?: string;
    readonly SMTP_PORT?: string;
    readonly SMTP_REQUIRE_TLS?: string;
    readonly SMTP_USER?: string;
    readonly SMTP_PASSWORD?: string;
    readonly SMTP_FROM?: string;
    // Storage settings
    readonly STORAGE_MODE?: string;
    readonly LOCAL_STORAGE_ROOT_FOLDER?: string;
    readonly S3_STORAGE_REGION?: string;
    readonly S3_STORAGE_BUCKET?: string;
    readonly S3_STORAGE_ROOT_FOLDER?: string;
    readonly S3_STORAGE_ENDPOINT?: string;
    readonly MAX_UPLOAD_SIZE_MB?: string;
    readonly S3_STORAGE_PART_SIZE_MB?: string;
    readonly S3_STORAGE_QUEUE_SIZE?: string;
    readonly AWS_S3_ENDPOINT?: string;
    readonly AWS_ACCESS_KEY_ID?: string;
    readonly AWS_SECRET_ACCESS_KEY?: string;
    readonly AWS_VIRTUAL_HOSTING?: string;
    readonly AWS_HTTPS?: string;
  }
}
