# Quickstart

This is the fastest way to try SoilHive on your own machine. Admins sign in with a password, so you don't need an identity provider.

- To run SoilHive on a server, with HTTPS and user accounts, see [Production install with Docker](production-install.md).
- To run your own changes, or try sign-in with Keycloak and per-person access, see [Docker Compose from a clone](docker-compose-from-a-clone.md).

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with the Compose plugin (`docker compose`, not the older `docker-compose`)
- Free ports `3000` (frontend) and `4001` (backend)

## Start the stack

Make an empty folder and save this as `compose.yaml` in it:

```yaml
name: soilhive-quickstart

services:
  postgis:
    image: postgis/postgis:18-3.6
    platform: linux/amd64
    command: ['postgres', '-c', 'postgis.gdal_enabled_drivers=ENABLE_ALL']
    environment:
      POSTGRES_DB: database
      POSTGRES_USER: dbuser
      POSTGRES_PASSWORD: dbpass
    volumes:
      - postgis_data:/var/lib/postgresql
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U dbuser -d database']
      interval: 5s
      timeout: 5s
      retries: 20
      start_period: 30s

  backend:
    image: ghcr.io/varda-ag/soilhive-core-backend:latest
    environment:
      POSTGRES_HOST: postgis
      POSTGRES_PORT: 5432
      POSTGRES_DB: database
      POSTGRES_USER: dbuser
      POSTGRES_PASSWORD: dbpass
      POSTGRES_SCHEMA: soilhive
      # Passwords "superadmin" and "dataadmin". Compose needs each $ written as $$
      SUPER_ADMIN_PASSWORD_HASH: '$$2a$$10$$OaWUPUR7csoiBYqzp3jq8.s336/WXRvMIWGFluF3BvO/6l/0TYHMq'
      DATA_ADMIN_PASSWORD_HASH: '$$2a$$10$$.oAbT7ZPV75DAhmYTSgW3ucDSFj00wvN/R.bq8.4Y1gL.aQxYAMQ2'
      SELF_SIGNING_SECRET: quickstart-demo-signing-secret
      PLUGIN_TOKEN_SECRET: quickstart-demo-plugin-token-secret-not-for-real-use
      CORE_PUBLIC_URL: http://localhost:4001/api/v1
      LOCAL_STORAGE_ROOT_FOLDER: /app/storage
      JSON_PAYLOAD_LIMIT: 4MB
      APP_BASE_URL: http://localhost:3000
    volumes:
      - storage:/app/storage
    ports:
      - '4001:3000'
    depends_on:
      postgis:
        condition: service_healthy

  frontend:
    image: ghcr.io/varda-ag/soilhive-core-frontend:latest
    environment:
      PORT: 3000
      BACKEND_BASE_URL: http://localhost:4001/api/v1
      APP_BASE_URL: http://localhost:3000
    ports:
      - '3000:3000'

volumes:
  postgis_data:
  storage:
```

Then, from that folder:

```
docker compose up -d
```

This starts three containers:

- **postgis**: PostgreSQL with PostGIS, holding the harmonized soil data and its geospatial indexes.
- **backend**: the SoilHive API (upload, harmonization, search, export), with interactive OpenAPI (Swagger) docs.
- **frontend**: the web app to search, browse, upload and download soil datasets.

Once they are up:

- Frontend: http://localhost:3000/
- Backend API docs: http://localhost:4001/docs/

To stop the stack, run `docker compose down`. Add `-v` to also delete the database and the uploaded files.

To move to the newest release, run `docker compose pull`, then `docker compose up -d`.

## Configuration

All settings are in the `environment:` block of each service. The ones that matter most:

| Variable(s)                                                                             | Service  | Purpose                                                                                                                                                         |
| --------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_HOST`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_SCHEMA` | backend  | Connection to the `postgis` database.                                                                                                                           |
| `SUPER_ADMIN_PASSWORD_HASH`, `DATA_ADMIN_PASSWORD_HASH`                                 | backend  | bcrypt hashes of the two admin passwords. Setting them, with no `OIDC_*` values, puts the platform in `password` mode, see [Authentication](authentication.md). |
| `SELF_SIGNING_SECRET`                                                                   | backend  | Signs the tokens the backend issues, including the admins' sign-in tokens.                                                                                      |
| `PLUGIN_TOKEN_SECRET`, `CORE_PUBLIC_URL`                                                | backend  | Let plugins call their own backend as the signed-in user, see [environment configuration](backend/environment-configuration.md#plugin-tokens).                  |
| `LOCAL_STORAGE_ROOT_FOLDER`                                                             | backend  | Where uploaded and exported files are kept: the `storage` volume, so they survive a new image.                                                                  |
| `SMTP_HOST` and the other `SMTP_*`                                                      | backend  | The mail server for Notification Emails. Not set here, so no email is sent, see [environment configuration](backend/environment-configuration.md#email).        |
| `APP_BASE_URL`, `APP_BASE_PATH`                                                         | both     | The public address of the app, and the path it is served under if not `/`. The backend uses them for the links in emails, so give both the same values.         |
| `PORT`, `BACKEND_BASE_URL`                                                              | frontend | The port the frontend listens on, and where the browser reaches the backend API.                                                                                |

> **These are demo values, written into the file for convenience.** They are fine on your own machine. Don't expose this stack publicly: use the [production install](production-install.md) instead.

To change an admin password, make a new hash with the backend image. It prints the hash with each `$` already doubled, ready to paste:

```
docker run --rm ghcr.io/varda-ag/soilhive-core-backend:latest node -e 'console.log(require("bcrypt").hashSync(process.argv[1], 10).split("$").join("$$"))' 'your new password'
```

For every other backend option (S3 storage, logging, CORS origins, and more), see [backend/.env-example](../backend/.env-example).

## Signing in

Click **Log in** in the header. There are no usernames: the password decides the role.

| Password     | Role          | What it's for                                                                                                                                                                                                        |
| ------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `superadmin` | `super-admin` | Everything `data-admin` can do, plus platform-wide settings: logo and colours, terms and conditions, privacy policy, notification banner, default map settings. It can also delete or export platform configuration. |
| `dataadmin`  | `data-admin`  | Upload, map, clean and publish datasets in the Admin console, manage map-based filters, and edit (but not delete) platform configuration.                                                                            |

You don't need to sign in to search, browse, filter or download published datasets.

## Sample dataset

[quickstart-sample-data/random_east_west_africa_soil_samples.csv](../quickstart-sample-data/random_east_west_africa_soil_samples.csv) is a small CSV for trying the ingestion flow end to end. Download it from GitHub (**Download raw file**). It has a WKT polygon column, a depth range and six soil properties (pH, organic carbon, total nitrogen, clay %, sand %, CEC):

```
WKT,depth,pH,SOC_g_kg,TN_g_kg,clay_pct,sand_pct,CEC_cmolc_kg
"POLYGON ((36.066386 -0.303459,36.067014 -0.303459,...))",0-20,6.3,24.8,2.2,34,36,18.4
...
```

Its values are random and have no real-world meaning. Use [quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md](../quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md) as the reference for **Field Mapping**.

The file has no license column: set one license for the whole dataset during **Field Mapping** or in the dataset settings (see the [supported licenses](../backend/docs/data-model/license_options.csv)).

## Walkthrough: exploring the platform

Configure the platform as `super-admin`, publish data as `data-admin`, then see what an anonymous visitor gets. Once signed in, **Log out** is in the account menu (top right).

### 1. Configure the platform (`super-admin`)

Log in with `superadmin` and open the **Admin console**:

- **Look & Feel**: upload a logo in the **Logo** tab, and set button, filter and background colours in **Customize colors**, with a live preview. Click **Publish** when you're happy with it.
- **Map settings**: drag and zoom the map to the area shown when someone first opens the platform, then **Save changes**.

Only `super-admin` sees these two items, along with **Terms and Conditions**, **Privacy Policy** and **Notification Banner**.

### 2. Upload a dataset (`data-admin`)

Log out, log in with `dataadmin`, open the **Admin console**, and go to **Data Publication** → **Add a Dataset**. The wizard has four steps:

1. **General Info** — name and describe the dataset
2. **File Upload** — upload the [sample dataset](#sample-dataset) (or your own file)
3. **Field Mapping** — map `pH`, `SOC_g_kg`, `TN_g_kg`, `clay_pct`, `sand_pct`, and `CEC_cmolc_kg` to the matching SoilHive vocabulary properties and specify their original units, as listed in the [mapping reference](../quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md); the `WKT` geometry and `depth` columns are detected automatically
4. **Preview** — review the parsed rows, drop any bad ones, and confirm the load

See [Data Management Portal](loading-data/1-datasets-publication.md) for the full, detailed walkthrough of this flow, and [Loading vector data](loading-data/1a-loading-vector-data.md) for supported file formats and mapping rules. Raster datasets follow a shorter path, described in [Loading raster data](loading-data/1b-loading-raster-data.md).

### 3. Choose visibility and publish

On the dataset's **Dataset settings** page, pick **Data visibility**:

- **Public dataset**: everyone can view and download it.
- **Private dataset**: only data administrators, and the people they grant access to.

Pick **Private dataset** and click **Publish**. Leave the **Who can access this dataset** list empty: in `password` mode nobody signs in by email, so a grant would have no one to use it.

> On a fresh instance with no Terms & Conditions or Privacy Policy, **Publish** warns about it. Click **Proceed anyway**.

### 4. Check what an anonymous visitor sees

Log out (or open a private window) and find the dataset: its metadata is shown, because private datasets are always discoverable, but preview and download are not available. Log back in with `dataadmin`: both work.

Granting a private dataset to named people needs sign-in by email, through an identity provider. The [production install](production-install.md) and the [stack from a clone](docker-compose-from-a-clone.md#per-person-access) both have one.

## Post-setup validation

- [ ] http://localhost:4001/docs/ loads the backend's Swagger UI
- [ ] `curl http://localhost:4001/api/v1/auth/config` returns `{"authMode":"password"}`
- [ ] http://localhost:3000/ loads the frontend with the map and search
- [ ] **Log in** with `dataadmin` shows the **Admin console** in the account menu

## Troubleshooting

- **Log in fails with `superadmin` or `dataadmin`.** A hash you edited lost its doubled `$$`: Compose reads a single `$` as a variable and drops it. Make the hash again with the command in [Configuration](#configuration).
- **Port `3000` or `4001` is already in use.** Change the left side of that `ports:` mapping. For a new frontend port, also update `APP_BASE_URL` on both services and add `CORS_ORIGINS: http://localhost:<port>` to the backend (by default it only accepts `http://localhost:3000`). For a new backend port, also update `BACKEND_BASE_URL` and `CORE_PUBLIC_URL`.
- **Starting over.** `docker compose down -v` removes the containers, the database and the stored files, so the next `docker compose up -d` starts clean.

## Next steps

- [Production install with Docker](production-install.md): run SoilHive on a server, with HTTPS and Keycloak
- [Docker Compose from a clone](docker-compose-from-a-clone.md): build from your own checkout, with Keycloak and demo users
- [Authentication](authentication.md): authentication modes and configuration in more depth
- [Keycloak setup](keycloak-setup.md): how the `soilhive` realm/client were built, or how to set up your own
- [Frontend](frontend.md) / [Backend](backend.md): running and developing each service outside of Docker
- [Data Management Portal](loading-data/1-datasets-publication.md): the full data upload/harmonization/publication workflow, with per-data-type guides for [vector](loading-data/1a-loading-vector-data.md) and [raster](loading-data/1b-loading-raster-data.md)
- [Map based filters](map-based-filters.md): configuring the map's filter options
- [Bare metal install](bare-metal-install.md): running the platform without containers
