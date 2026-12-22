# Production install with Docker

Run SoilHive on one Linux server with Docker Compose: HTTPS with automatic certificates, Keycloak for user accounts, and only ports `80` and `443` open to the outside. It fits the **Pilot** and **Small Production** profiles in [System Requirements](infrastructure.md). No clone of this repository is needed.

To try SoilHive on your own machine first, use the [Quickstart](quickstart.md). To run without containers, see [Bare metal install](bare-metal-install.md).

## What you get

Five containers, all on one hostname:

| Container    | Role                                                        | Reached at                                                                                                     |
| ------------ | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **caddy**    | Reverse proxy: HTTPS, certificates, routing                 | `https://<host>/` (the only published ports: `80`, `443`)                                                      |
| **frontend** | The web app                                                 | `https://<host>/`                                                                                              |
| **backend**  | The SoilHive API and its Swagger docs                       | `https://<host>/api/v1/`, `https://<host>/docs/`                                                               |
| **keycloak** | Sign-in and user accounts                                   | `https://<host>/auth/realms/…` for sign-in; its admin console only through an [SSH tunnel](#3-set-up-keycloak) |
| **postgis**  | PostgreSQL with PostGIS: SoilHive's database and Keycloak's | not reachable from outside                                                                                     |

## Prerequisites

- A Linux server sized as in [System Requirements](infrastructure.md), with SSH access
- [Docker Engine](https://docs.docker.com/engine/install/) with the Compose plugin, version 2.23.1 or later (`docker compose version`)
- A DNS name for the server, for example `soilhive.example.org`, with an `A` (and `AAAA` if you use IPv6) record pointing to it
- Ports `80` and `443` open to the internet. Automatic certificates need both reachable. With [your own certificate](#your-own-certificate), `443` is enough, and `80` only redirects to HTTPS.

## 1. Create the files

Make a folder for the stack, for example `/opt/soilhive`, and work from it.

Create `.env` with random secrets, then set `SOILHIVE_HOST` and `SOILHIVE_VERSION` in it:

```bash
cat > .env <<EOF
# The server's DNS name, without https://
SOILHIVE_HOST=soilhive.example.org
# The release to run (vX.Y.Z - see the repository's releases). Empty runs latest.
SOILHIVE_VERSION=
POSTGRES_PASSWORD=$(openssl rand -hex 32)
KEYCLOAK_ADMIN_PASSWORD=$(openssl rand -hex 16)
SELF_SIGNING_SECRET=$(openssl rand -hex 32)
PLUGIN_TOKEN_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 .env
```

Compose reads `.env` from the same folder. If a secret is missing, `docker compose` stops with an error.

Save this as `compose.yaml` next to it:

```yaml
name: soilhive

services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - '80:80'
      - '443:443'
    configs:
      - source: caddyfile
        target: /etc/caddy/Caddyfile
    volumes:
      - caddy_data:/data
      - caddy_config:/config
      # Your own certificate: uncomment, and the tls line in the Caddyfile below
      # - /etc/ssl/soilhive:/certs:ro
    networks:
      default:
        aliases:
          # Lets the frontend's server reach the API at the public address without leaving Docker
          - ${SOILHIVE_HOST:?}
    depends_on:
      - frontend
      - backend
      - keycloak

  postgis:
    image: postgis/postgis:18-3.6
    platform: linux/amd64
    restart: unless-stopped
    command: ['postgres', '-c', 'postgis.gdal_enabled_drivers=ENABLE_ALL']
    environment:
      POSTGRES_DB: soilhive
      POSTGRES_USER: soilhive
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}
    configs:
      # Runs once, on an empty database folder
      - source: keycloak_database
        target: /docker-entrypoint-initdb.d/20-keycloak.sql
    volumes:
      - postgis_data:/var/lib/postgresql
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U soilhive -d soilhive']
      interval: 5s
      timeout: 5s
      retries: 20
      start_period: 30s

  keycloak:
    image: quay.io/keycloak/keycloak:26.8
    restart: unless-stopped
    command: start
    environment:
      KC_DB: postgres
      KC_DB_URL: jdbc:postgresql://postgis:5432/keycloak
      KC_DB_USERNAME: soilhive
      KC_DB_PASSWORD: ${POSTGRES_PASSWORD:?}
      KC_HTTP_ENABLED: 'true'
      KC_HTTP_RELATIVE_PATH: /auth
      KC_PROXY_HEADERS: xforwarded
      # Address taken from each request: the public one through Caddy, localhost through the SSH tunnel.
      # Caddy only passes requests for SOILHIVE_HOST and sets X-Forwarded-* itself.
      KC_HOSTNAME_STRICT: 'false'
      KC_BOOTSTRAP_ADMIN_USERNAME: admin
      KC_BOOTSTRAP_ADMIN_PASSWORD: ${KEYCLOAK_ADMIN_PASSWORD:?}
    ports:
      # Admin console, on the server's loopback only: reach it through an SSH tunnel
      - '127.0.0.1:8080:8080'
    depends_on:
      postgis:
        condition: service_healthy

  backend:
    image: ghcr.io/varda-ag/soilhive-core-backend:${SOILHIVE_VERSION:-latest}
    restart: unless-stopped
    environment:
      POSTGRES_HOST: postgis
      POSTGRES_PORT: 5432
      POSTGRES_DB: soilhive
      POSTGRES_USER: soilhive
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}
      POSTGRES_SCHEMA: soilhive
      SELF_SIGNING_SECRET: ${SELF_SIGNING_SECRET:?}
      PLUGIN_TOKEN_SECRET: ${PLUGIN_TOKEN_SECRET:?}
      CORE_PUBLIC_URL: https://${SOILHIVE_HOST}/api/v1
      OIDC_JWKS_URL: http://keycloak:8080/auth/realms/soilhive/protocol/openid-connect/certs
      OIDC_AUTHORITY: https://${SOILHIVE_HOST}/auth/realms/soilhive
      OIDC_CLIENT_ID: soilhive
      OIDC_REDIRECT_URI: https://${SOILHIVE_HOST}/
      OIDC_POST_LOGOUT_REDIRECT_URI: https://${SOILHIVE_HOST}/
      OIDC_SILENT_REDIRECT_URI: https://${SOILHIVE_HOST}/
      OIDC_SCOPE: openid
      CORS_ORIGINS: https://${SOILHIVE_HOST}
      LOCAL_STORAGE_ROOT_FOLDER: /app/storage
      JSON_PAYLOAD_LIMIT: 4MB
    volumes:
      - storage:/app/storage
    depends_on:
      postgis:
        condition: service_healthy

  frontend:
    image: ghcr.io/varda-ag/soilhive-core-frontend:${SOILHIVE_VERSION:-latest}
    restart: unless-stopped
    environment:
      PORT: 3000
      BACKEND_BASE_URL: https://${SOILHIVE_HOST}/api/v1
      APP_BASE_URL: https://${SOILHIVE_HOST}

configs:
  caddyfile:
    # Compose fills in ${SOILHIVE_HOST}. Don't use Caddy's own {$VAR} here: Compose would rewrite it
    content: |
      ${SOILHIVE_HOST} {
        # Your own certificate: uncomment, and the volume of the caddy service
        # tls /certs/fullchain.pem /certs/privkey.pem

        @keycloak path /auth/realms/* /auth/resources/*
        @backend path /api/* /docs /docs/*

        route {
          # Keycloak's admin realm and console stay internal
          respond /auth/realms/master* 404
          reverse_proxy @keycloak keycloak:8080
          respond /auth/* 404
          reverse_proxy @backend backend:3000
          reverse_proxy frontend:3000
        }
      }
  keycloak_database:
    content: |
      CREATE DATABASE keycloak;

volumes:
  postgis_data:
  storage:
  caddy_data:
  caddy_config:
```

## 2. Start the stack

```
docker compose up -d
```

The first start takes a few minutes: Caddy gets a certificate, Keycloak builds itself, and the backend sets up the database. Watch it with `docker compose logs -f`. Then https://soilhive.example.org/ (your `SOILHIVE_HOST`) shows the app. Search and browse work right away; sign-in needs the next step.

## 3. Set up Keycloak

Keycloak's admin console is not published. Open an SSH tunnel from your own computer:

```
ssh -L 8080:127.0.0.1:8080 <you>@<server>
```

Keep it open, and go to http://localhost:8080/auth/admin/. Sign in as `admin`, with the `KEYCLOAK_ADMIN_PASSWORD` from `.env`. Keycloak makes that account temporary. In the `master` realm, create your own admin user with the `admin` role, sign in with it, and delete `admin`.

Then follow [Keycloak setup](keycloak-setup.md) from step 3, with the values `compose.yaml` expects:

| Setting                         | Value                       |
| ------------------------------- | --------------------------- |
| Realm name                      | `soilhive`                  |
| Client ID                       | `soilhive`                  |
| Valid redirect URIs             | `https://<SOILHIVE_HOST>/*` |
| Valid post logout redirect URIs | `+`                         |
| Web origins                     | `+`                         |

Skip its step 11: `compose.yaml` already sets the backend's `OIDC_*` values. Create the people who will use SoilHive in the `soilhive` realm, and give admins the `data-admin` or `super-admin` client role.

To check, open the app, click **Log in** and sign in as one of those people. Keycloak sends you back to the app, and an admin also sees the **Admin console** in the account menu.

## Your own certificate

To use a certificate you already have instead of an automatic one:

1. Put the full chain (server certificate, then intermediates) and the unencrypted key, both PEM, in a folder on the server, for example `/etc/ssl/soilhive/fullchain.pem` and `/etc/ssl/soilhive/privkey.pem`. Caddy runs as root, so a key readable only by root is fine.
2. In `compose.yaml`, uncomment the `/etc/ssl/soilhive:/certs:ro` volume of the `caddy` service and the `tls` line in the Caddyfile.
3. Run `docker compose up -d`.

Caddy reads the files when it starts. After renewing the certificate, replace the files and run `docker compose restart caddy`.

For a test server with no public DNS name, use `tls internal` instead: Caddy issues a certificate from its own authority, which browsers warn about.

## Configuration

- **Other backend options** (logging, upload size, export limits, and more): add them to the `backend` service's `environment:`, see [environment configuration](backend/environment-configuration.md) and [backend/.env-example](../backend/.env-example).
- **Other frontend options** (map tiles token, analytics, feature flags): see [Frontend setup](frontend/setup.md).
- **Email.** To send Notification Emails, set the `SMTP_*` options on the backend, and `APP_BASE_URL: https://${SOILHIVE_HOST}` as on the frontend, see [environment configuration](backend/environment-configuration.md#email). Keep `SMTP_PASSWORD` in `.env`.
- **Storage.** Uploaded and exported files are kept in the `storage` volume. To use S3 instead, set `STORAGE_MODE: s3` and the `S3_STORAGE_*` options on the backend.
- **Your own identity provider.** Remove the `keycloak` service and `caddy`'s dependency on it, and point the backend's `OIDC_*` values at your provider (for providers other than Keycloak, `OIDC_SCOPE: openid email`), see [Authentication](authentication.md). The client and roles it needs are described in [Keycloak setup](keycloak-setup.md).
- **Map-based filters** are installed after the first start, see [Map based filters](map-based-filters.md).

## Backups

Back up both databases and the stored files. From the stack's folder:

```bash
docker compose exec -T postgis pg_dump -U soilhive -Fc soilhive > soilhive-$(date +%F).dump
docker compose exec -T postgis pg_dump -U soilhive -Fc keycloak > keycloak-$(date +%F).dump
docker run --rm -v soilhive_storage:/data:ro -v "$PWD":/backup alpine tar czf /backup/storage-$(date +%F).tgz -C /data .
```

Keep the copies, and `.env`, off the server. Each database can be restored on its own with `pg_restore --clean --if-exists`, with the `backend` or `keycloak` container stopped.

## Upgrading

1. [Back up](#backups).
2. Set `SOILHIVE_VERSION` in `.env` to the new release.
3. Run `docker compose pull`, then `docker compose up -d`.

The backend updates the database when it starts. To go back to an older release afterwards, restore the backup taken in step 1: the older release may not run on the updated database.

To upgrade Keycloak, change its image tag in `compose.yaml` (for example `26.8` to `26.9`), back up its database, and run the same two commands.

## Troubleshooting

- **No certificate, or the browser warns about it.** Run `docker compose logs caddy`. The DNS record must point to this server, and ports `80` and `443` must be reachable from the internet.
- **`required variable ... is missing a value`.** That variable is empty in `.env`, or `.env` isn't in the folder you run `docker compose` from.
- **Keycloak says "Invalid parameter: redirect_uri".** The `soilhive` client's **Valid redirect URIs** must be `https://<SOILHIVE_HOST>/*`.
- **Signed in, but no Admin console.** The user lacks the `data-admin` or `super-admin` client role, or the role isn't mapped to its client scope (steps 6 to 10 of [Keycloak setup](keycloak-setup.md)).
- **`https://<host>/auth/admin/` answers 404.** Caddy blocks it on purpose. Use the [SSH tunnel](#3-set-up-keycloak).
- **The app loads, but some pages (such as `/datasets`) fail, and the frontend logs certificate errors.** Your own certificate comes from a private authority that Node.js doesn't trust. Mount that authority's certificate into the `frontend` service and set `NODE_EXTRA_CA_CERTS` to its path.
- **Uploads of large files fail.** Raise the backend's `MAX_UPLOAD_SIZE_MB` (default 5000). Caddy sets no limit of its own.
