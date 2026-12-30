# Bare-metal installation

This guide covers running all platform services directly on the host without Docker. To run them in containers instead, see [Production install with Docker](production-install.md).

---

## Dependency overview

| Dependency | Minimum version | Notes |
|---|---|---|
| Node.js | **24.x** | LTS; backend and frontend |
| pnpm | **10.x** | Monorepo package manager |
| PostgreSQL | **16.x** | 17+ recommended |
| PostGIS | **3.4** | Must match the installed PostgreSQL major version |
| GDAL | **3.8** | Required by the backend |

---

## 1. PostgreSQL + PostGIS

### Install

**macOS (Homebrew)**
```sh
brew install postgresql@17 postgis
brew services start postgresql@17
```

**Ubuntu / Debian**
```sh
sudo apt install postgresql postgresql-contrib postgis postgresql-17-postgis-3
sudo systemctl enable --now postgresql
```

### Create the database and user

```sql
-- Connect as the postgres superuser
psql -U postgres

CREATE USER dbuser WITH PASSWORD 'dbpass';
CREATE DATABASE database OWNER dbuser;
\c database
CREATE SCHEMA soilhive
\q
```

---

## 2. GDAL

The backend uses GDAL command line tools.
The CLI utilities must be installed before starting the platform.

**macOS**
```sh
brew install gdal
```

**Ubuntu / Debian**
```sh
sudo apt install gdal-bin python3-gdal
```

Verify:
```sh
gdalinfo --version                       # 3.8 or newer
command -v gdal_footprint gdal_edit.py
ogrinfo --formats | grep -i libkml
```

---

## 3. Backend

### Prerequisites
- Node.js 24
- GDAL installed (step 2 above)

### Install

```sh
cd backend
cp .env-example .env   # then edit .env — see section 5
npm install
```

### Run migrations

```sh
npm run build
npm run typeorm migration:run -- -d dist/utils/migrations-data-source-with-schema.js
```

### Start

```sh
# Development (hot-reload via nodemon)
npm run dev

# Production
npm run build && npm run start
```

The server listens on **http://localhost:4001** by default (`PORT` env var overrides).
Swagger docs are available at `/api/docs`.

---

## 4. Frontend

### Prerequisites
- Node.js 24
- pnpm (`npm install -g pnpm`)

### Install

From the repo root (installs all workspace packages):
```sh
pnpm install -r
```

### Configure runtime environment

Create `frontend/public/env-config.js` (only needed for local development — in
production the Express server generates this file from OS env vars at startup):

```js
window._env_ = {
  BACKEND_BASE_URL: 'http://localhost:4001',
  APP_BASE_URL: 'http://localhost:3000',
  APP_BASE_PATH: '',         // optional path the app is served under, e.g. '/app'
  MAPBOX_ACCESS_TOKEN: '',   // leave empty to disable map tiles
  GTM_CONTAINER_ID: '',      // optional Google Tag Manager container ID
  COOKIE_DOMAIN: '',         // optional cookie domain override
  FEATURE_FLAGS: '',         // optional feature flags
  IDP_LINK_EDIT_PERSONAL_DATA: '', // optional links on My profile (frontend/setup.md)
  IDP_LINK_CHANGE_PASSWORD: '',
  IDP_LINK_DELETE_ACCOUNT: '',
};
```

### Start

```sh
# Development (Rsbuild watch + Express SSR server)
cd frontend
pnpm dev
# or from the repo root: pnpm run dev

# Production
pnpm build
pnpm start
# or with explicit env vars:
BACKEND_BASE_URL=https://api.example.com APP_BASE_URL=https://app.example.com MAPBOX_ACCESS_TOKEN=pk.xxx pnpm start
```

The server listens on **http://localhost:3000** (`PORT` env var overrides).

---

## 5. Backend configuration (`.env`)

Copy `backend/.env-example` to `backend/.env` and set values:

```dotenv
# ── Server ────────────────────────────────────────────────────────────────────
CORS_ORIGINS=http://localhost:3000
PORT=4001                          # optional, default 4001
JSON_PAYLOAD_LIMIT=4MB

# ── Database ──────────────────────────────────────────────────────────────────
POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_DB=database
POSTGRES_USER=dbuser
POSTGRES_PASSWORD=dbpass
POSTGRES_SCHEMA=soilhive

# ── Authentication ────────────────────────────────────────────────────────────
# Mode is inferred from which variables are present (OIDC takes precedence).
# See docs/authentication.md for full details.

## Password mode — both hashes + secret required
SUPER_ADMIN_PASSWORD_HASH=$2a$10$OaWUPUR7csoiBYqzp3jq8.s336/WXRvMIWGFluF3BvO/6l/0TYHMq
DATA_ADMIN_PASSWORD_HASH=$2a$10$.oAbT7ZPV75DAhmYTSgW3ucDSFj00wvN/R.bq8.4Y1gL.aQxYAMQ2
SELF_SIGNING_SECRET=put-any-random-string-here

## Plugin tokens — let plugins call their own backend as the signed-in user (docs/adr/0065)
## A secret of at least 32 characters (openssl rand -hex 32), and this API's public base URL
# PLUGIN_TOKEN_SECRET=
# CORE_PUBLIC_URL=http://localhost:4001/api/v1

## OIDC mode — overrides password mode when set
## The three redirect URIs include the frontend's APP_BASE_PATH if it has one, e.g. http://localhost:3000/app
# OIDC_AUTHORITY=https://<keycloak-host>/realms/<realm>
# OIDC_CLIENT_ID=soilhive
# OIDC_REDIRECT_URI=http://localhost:3000
# OIDC_POST_LOGOUT_REDIRECT_URI=http://localhost:3000
# OIDC_SILENT_REDIRECT_URI=http://localhost:3000
# OIDC_SCOPE=openid
## Optional: issuers tokens may carry besides OIDC_AUTHORITY
# OIDC_ISSUER=
## Optional: the audience tokens must carry. Set it only once your realm adds it to access tokens
## (docs/keycloak-setup.md), or every sign-in is refused
# OIDC_AUDIENCE=soilhive

# ── Notification Emails ───────────────────────────────────────────────────────
## None is sent while SMTP_HOST or APP_BASE_URL is unset.
## See docs/backend/environment-configuration.md for full details.
# SMTP_HOST=smtp.example.org
# SMTP_PORT=587
# SMTP_REQUIRE_TLS=true              # false for a mail server with no TLS: the password goes unencrypted
# SMTP_USER=
# SMTP_PASSWORD=
# SMTP_FROM=SoilHive <no-reply@example.org>
## Where the app is served: the same values as the frontend's APP_BASE_URL and APP_BASE_PATH
APP_BASE_URL=http://localhost:3000
# APP_BASE_PATH=/

# ── Storage ───────────────────────────────────────────────────────────────────
## local filesystem (default for bare-metal)
STORAGE_MODE=local
LOCAL_STORAGE_ROOT_FOLDER=/tmp/soilhive-storage

## S3 (set STORAGE_MODE=s3 and fill in the fields below)
# STORAGE_MODE=s3
# S3_STORAGE_REGION=eu-central-1
# S3_STORAGE_BUCKET=my-bucket
# S3_STORAGE_ROOT_FOLDER=soilhive

## Maximum size of an uploaded file (POST /files and POST /frontend/logo), in MB
MAX_UPLOAD_SIZE_MB=5000

# ── Logging ───────────────────────────────────────────────────────────────────
LOG_LEVEL=info    # debug | info | warn | error
```

The default hashes in `.env-example` correspond to the passwords `superadmin`
(super-admin) and `dataadmin` (data-admin). Change them for any non-local environment.

---

## 6. Authentication modes

| Mode | When active | What it enables |
|---|---|---|
| `none` | No auth variables set | Read-only; all write endpoints are blocked |
| `password` | `SUPER_ADMIN_PASSWORD_HASH` + `DATA_ADMIN_PASSWORD_HASH` + `SELF_SIGNING_SECRET` set | Simple two-role auth |
| `oidc` | Any `OIDC_*` variable set | Full OIDC via external IdP (Keycloak or any provider) |

OIDC takes precedence over password when both are configured.
See [docs/authentication.md](authentication.md) and [docs/keycloak-setup.md](keycloak-setup.md).

---

## 7. Optional: Keycloak (OIDC provider)

If you want OIDC authentication without Docker, download and run Keycloak directly:

1. Download Keycloak from https://www.keycloak.org/downloads
2. Start it in dev mode (uses embedded H2 database):
   ```sh
   bin/kc.sh start-dev --http-port=8080
   ```
3. Open http://localhost:8080, create a realm, a client, and a user.
4. Set the `OIDC_*` backend env vars as described in step 5.

See [docs/keycloak-setup.md](keycloak-setup.md) for the full configuration walkthrough.

---

## 8. Optional: S3-compatible storage (MinIO)

For local development with S3 storage without Docker, download and run MinIO directly:

**macOS (Homebrew)**
```sh
brew install minio/stable/minio
minio server /tmp/minio-data --console-address ":9001"
```

**Linux**
```sh
wget https://dl.min.io/server/minio/release/linux-amd64/minio
chmod +x minio
./minio server /tmp/minio-data --console-address ":9001"
```

MinIO listens on **http://localhost:9000** (API) and **http://localhost:9001** (web console).
Default credentials: `minioadmin` / `minioadmin`.

Create the bucket via the console or CLI:
```sh
# Install the MinIO client
brew install minio/stable/mc   # macOS
# or: wget https://dl.min.io/client/mc/release/linux-amd64/mc && chmod +x mc

mc alias set local http://localhost:9000 minioadmin minioadmin
mc mb local/soilhive-local
```

Then set in `.env`:
```dotenv
STORAGE_MODE=s3
S3_STORAGE_REGION=us-east-1
S3_STORAGE_BUCKET=soilhive-local
S3_STORAGE_ROOT_FOLDER=data
S3_ENDPOINT=http://localhost:9000
S3_ACCESS_KEY_ID=minioadmin
S3_SECRET_ACCESS_KEY=minioadmin
S3_FORCE_PATH_STYLE=true
```

---

## 9. Startup order

Services must start in this order because later ones depend on earlier ones:

1. **PostgreSQL + PostGIS** — database must be reachable
2. **Backend** — runs migrations on first start, exposes API on `:4001`
3. **Frontend** — connects to backend at `BACKEND_BASE_URL`
4. **Keycloak** *(optional)* — can start in parallel with the backend

---

## 10. Verification

| Check | Command / URL |
|---|---|
| PostgreSQL running | `psql -U dbuser -d database -c "SELECT PostGIS_Version();"` |
| Backend health | `curl http://localhost:4001/health` |
| API docs | http://localhost:4001/api/docs |
| Frontend health | `curl http://localhost:3000/health` |
| Frontend UI | http://localhost:3000 |
