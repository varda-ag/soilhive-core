# Quickstart

The fastest way to try SoilHive is to boot up the full stack with a single Docker Compose command. No manual setup, dependency installs, or configuration is required — Compose builds and starts every service, provisions a test identity provider, and wires everything together for you.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with the Compose plugin (`docker compose`, not the older standalone `docker-compose`)
- Make sure these ports are free on your machine: `3000` (frontend), `4001` (backend), `5432` (Postgres), `8080` (Keycloak)

No other install step is required — the backend and frontend are built into Docker images by Compose itself.

## Start the stack

```
docker compose up -d
```

This builds and starts four containers:

- **postgis**: PostgreSQL with the PostGIS extension, used to store the harmonized soil data and its geospatial indexes.
- **keycloak**: the identity provider used for authentication and authorization across the platform. On first boot it automatically imports a `soilhive` realm with test user accounts, see [Demo user accounts](#demo-user-accounts) below.
- **backend**: the SoilHive API, including the data upload, harmonization, search, and export functionality, backed by an interactive OpenAPI (Swagger) docs page.
- **frontend**: the web application used to search, browse, upload, and download soil datasets.

Once the containers are up and healthy, you can reach each entry point at:

- Frontend: http://localhost:3000/
- Backend API docs: http://localhost:4001/docs/
- Keycloak admin console: http://localhost:8080/admin/master/console/ (Keycloak administration only, see [Keycloak admin console](#keycloak-admin-console))

To stop the stack, run `docker compose down`. Add `-v` to also remove the `postgis_data` volume and start from a completely clean database (and a freshly re-imported Keycloak realm) on the next run.

## Configuration

All configuration for the local stack lives in the `environment:` block of each service in `docker-compose.yml` — there's no separate `.env` file to create. The values that matter most:

| Variable(s)                                                                                          | Service  | Purpose                                                                                              |
| ---------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- |
| `POSTGRES_HOST`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_SCHEMA`              | backend  | Connection details for the `postgis` database.                                                       |
| `SELF_SIGNING_SECRET`                                                                                | backend  | Signs internal loopback requests the backend makes to itself, e.g. the bulk-load job writing ingested records back through its own API. Required regardless of auth mode. |
| `PLUGIN_TOKEN_SECRET`, `CORE_PUBLIC_URL`                                                              | backend  | Let plugins call their own backend as the signed-in user: the secret signs Plugin tokens, and the URL, the backend API as the browser reaches it, is their issuer. See [environment configuration](backend/environment-configuration.md#plugin-tokens). |
| `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_JWKS_URL`, `OIDC_REDIRECT_URI`, `OIDC_POST_LOGOUT_REDIRECT_URI`, `OIDC_SILENT_REDIRECT_URI`, `OIDC_SCOPE` | backend  | Point the platform at the local Keycloak `soilhive` realm/client so login works out of the box. See [Authentication](authentication.md) for what each one does. |
| `PORT`, `BACKEND_BASE_URL`, `APP_BASE_URL`                                                           | frontend | Which port the frontend listens on, where it reaches the backend API, the public origin to build absolute links to the app. |
| `KEYCLOAK_ADMIN`, `KEYCLOAK_ADMIN_PASSWORD`                                                          | keycloak | Master realm admin credentials, for Keycloak only (not a SoilHive login), see [Keycloak admin console](#keycloak-admin-console). |

> **These are demo-only credentials, hardcoded in `docker-compose.yml` for convenience.** They're fine for exploring the platform locally, but this Compose setup is not meant to be exposed publicly or reused as-is for a real deployment.

`OIDC_JWKS_URL` uses the Docker service hostname `keycloak:8080` (it's fetched by the backend container itself), while the other `OIDC_*` values use `localhost` (they're handed to your browser, which can't resolve Docker service names). If you change the frontend's published port away from `3000`, you'll need to update `OIDC_REDIRECT_URI`/`OIDC_POST_LOGOUT_REDIRECT_URI`/`OIDC_SILENT_REDIRECT_URI` and the `redirectUris` in [quickstart-sample-data/soilhive-realm.json](../quickstart-sample-data/soilhive-realm.json) to match, or login will fail — see [Troubleshooting](#troubleshooting).

The backend supports several more options not set by default in `docker-compose.yml` (alternate storage backends, logging verbosity, CORS origins, password-based auth instead of OIDC, etc.) — see [backend/.env-example](../backend/.env-example) for the full list, and [Authentication](authentication.md) for the available auth modes.

## Keycloak admin console

Keycloak holds two realms, each with its own users:

| Realm      | Users                                     | Used for                                                       |
| ---------- | ----------------------------------------- | -------------------------------------------------------------- |
| `master`   | `admin` / `admin_password`                | Administering Keycloak itself. **Cannot log in to SoilHive.**  |
| `soilhive` | the [demo accounts](#demo-user-accounts)  | Logging in to SoilHive (`OIDC_AUTHORITY` points to this realm) |

Sign in to http://localhost:8080/admin/master/console/ as `admin`. The console opens on the `master` realm, where the demo users don't exist. Switch to `soilhive` (**Manage realms** → `soilhive`) before viewing or adding users, or go straight to http://localhost:8080/admin/master/console/#/soilhive/users.

For routine use of the platform, the demo accounts are enough.

### Adding a SoilHive user

With the `soilhive` realm selected:

1. **Users** → **Add user**. Fill in username, email, first and last name (Keycloak prompts for missing ones on first login). Dataset access grants match on the email.
2. **Credentials** tab → **Set password**. Turn **Temporary** off, or the user must change it on first login.
3. Optional: **Role mapping** tab → **Assign role** → **Client roles**, then pick `data-admin` or `super-admin` of the `soilhive` client. Without a role the user can log in but doesn't get the **Admin console**.

Users created in `master` can't log in to SoilHive.

## Demo user accounts

On first boot, Keycloak automatically imports a `soilhive` realm (see [quickstart-sample-data/soilhive-realm.json](../quickstart-sample-data/soilhive-realm.json)) with an OIDC client and three test users, so you have something to log in with right away — no manual setup in the Keycloak admin console required. The import is idempotent: it only runs once per Postgres volume, so re-running `docker compose up -d` or restarting the containers won't reset or duplicate the realm.

| Username      | Password   | Email                        | Role          | What it's for                                                                                        |
| ------------- | ---------- | ---------------------------- | ------------- | ---------------------------------------------------------------------------------------------------- |
| `user`        | `password` | `user@soilhive.local`        | none          | An authenticated account with no elevated role. Search, browse, and download work the same as anonymously, except for datasets specifically shared with it (see [step 4](#4-check-what-each-account-can-see) of the walkthrough); the **Admin console** option also correctly stays hidden for this account. |
| `data-admin`  | `password` | `data-admin@soilhive.local`  | `data-admin`  | Can upload, map, clean, and publish datasets through the Admin console's Data Publication panel, manage map-based filters, and edit (but not delete) platform configuration. This is the account to use for the [ingestion walkthrough](#2-upload-a-dataset-data-admin) below. |
| `super-admin` | `password` | `super-admin@soilhive.local` | `super-admin` | Everything `data-admin` can do, plus platform-wide settings: branding/logo, terms & conditions, privacy policy, notification banner, and default map settings, and can delete or export platform configuration. |

These users live in the `soilhive` realm: in the Keycloak admin console you only see them after [switching to it](#keycloak-admin-console).

Note that you don't need to log in at all to search, browse, filter, or download published datasets — that's available anonymously. Logging in is only required to reach the Admin console.

## Sample dataset

[quickstart-sample-data/random_east_west_africa_soil_samples.csv](../quickstart-sample-data/random_east_west_africa_soil_samples.csv) is a small, ready-to-upload CSV, so you can try the ingestion flow end to end without finding a file of your own first. Its values were randomly generated and have no real-world meaning.

- **24 rows**: 12 sampling plots, each with one row for the `0-20` cm depth range and one for `0-50` cm.
- **Locations**: the `WKT` column holds each plot as a WKT polygon, a small square about 70–90 m across, in Ghana, Kenya, Tanzania and Malawi.
- **Depth**: a single `depth` column holds the range, e.g. `0-20`, which SoilHive splits into minimum and maximum depth.
- **Soil properties**: six columns, with the unit in each column name: `pH`, `SOC_g_kg` (organic carbon, g/kg), `TN_g_kg` (total nitrogen, g/kg), `clay_pct` and `sand_pct` (clay and sand, %), and `CEC_cmolc_kg` (cation exchange capacity, cmolc/kg). Every row has a value for all six.

```
WKT,depth,pH,SOC_g_kg,TN_g_kg,clay_pct,sand_pct,CEC_cmolc_kg
"POLYGON ((36.066386 -0.303459,36.067014 -0.303459,36.067014 -0.302741,36.066386 -0.302741,36.066386 -0.303459))",0-20,6.3,24.8,2.2,34,36,18.4
...
```

[quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md](../quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md) lists what to pick for each column during **Field Mapping**: the SoilHive property, the unit, and the analytical methodology.

The file doesn't include a `licence` column — during the **Field Mapping** or dataset settings step, set a single fixed license for the whole dataset instead (see the platform's [supported licenses list](../backend/docs/data-model/license_options.csv)).

## Walkthrough: exploring the platform

This walks through configuring the platform as `super-admin`, then publishing data as `data-admin`, and finally checking how visibility affects what other users can see. Click **Login** in the header to sign in with any of the [demo accounts](#demo-user-accounts); the account menu (top-right, once logged in) has a **Logout** option, use it to switch accounts between steps.

### 1. Configure the platform (`super-admin`)

Log in as `super-admin` and open the **Admin console**:

- **Look & Feel** → **Logo** tab to upload a picture, and **Customize colors** tab to set colors for primary/secondary/tertiary buttons, filter pills, and backgrounds, with a live preview — click **Publish** when you're happy with it.
- **Map Settings** → drag/zoom the map to the area you want shown by default when a user first opens the platform (the **Default map extent**), then **Save changes**.

Only `super-admin` sees these two menu items, along with **Terms and Conditions**, **Privacy Policy**, and **Notification Banner** — a `data-admin` account can't reach any of them.

### 2. Upload a dataset (`data-admin`)

Log out, log back in as `data-admin`, open the **Admin console**, and go to **Data Publication** → **Add a Dataset**. The wizard has four steps:

1. **General Info** — name and describe the dataset
2. **File Upload** — upload the [sample dataset](#sample-dataset) above (or your own file)
3. **Field Mapping** — map `pH`, `SOC_g_kg`, `TN_g_kg`, `clay_pct`, `sand_pct`, and `CEC_cmolc_kg` to the matching SoilHive vocabulary properties and specify their original units, as listed in the [mapping reference](../quickstart-sample-data/data_mappings_for_east_west_africa_soil_samples.md); the `WKT` geometry and `depth` columns are detected automatically
4. **Preview** — review the parsed rows, drop any bad ones, and confirm the load

See [Data Management Portal](loading-data/1-datasets-publication.md) for the full, detailed walkthrough of this flow, and [Loading vector data](loading-data/1a-loading-vector-data.md) for supported file formats and mapping rules. Raster datasets follow a shorter path, described in [Loading raster data](loading-data/1b-loading-raster-data.md).

### 3. Choose visibility and publish

Still on the dataset (its **Dataset settings** page), pick **Data visibility**:

- **Public dataset** — all users can view and download it
- **Private dataset** — only data administrators can, until you grant access to specific people

If you pick private, a **Who can access this dataset** panel appears: enter `user@soilhive.local` (the plain [demo `user` account](#demo-user-accounts)'s email) under **Enter email/s** and click **Add**, then **Publish**. This works even though that account has never touched the platform before — access is granted by email, not by an existing user record.

> If no Terms & Conditions or Privacy Policy have been configured yet (true on a fresh instance unless you set them up in step 1), **Publish** shows a warning about it — click **Proceed anyway** to continue.

### 4. Check what each account can see

Log out and back in as the plain `user` account: even though the dataset is private, it can now preview and download it, because its email was granted access in step 3. Log out entirely (or open an incognito window) and browse the same dataset anonymously: its metadata is still visible — private datasets are always discoverable — but preview and download are unavailable, since an anonymous visitor was never granted access.

## Post-setup validation

After `docker compose up -d`, a quick way to confirm everything is wired correctly:

- [ ] http://localhost:8080/admin/master/console/ loads the Keycloak admin login
- [ ] http://localhost:8080/admin/master/console/#/soilhive/users lists `user`, `data-admin` and `super-admin`
- [ ] http://localhost:4001/docs/ loads the backend's Swagger UI
- [ ] `curl http://localhost:4001/api/v1/auth/config` returns `{"authMode":"oidc", ...}`
- [ ] http://localhost:3000/ loads the frontend and shows the map/search view
- [ ] Clicking **Login** and signing in as `data-admin` redirects back to the app and shows the **Admin console** option in the account menu

## Troubleshooting

- **Demo users are missing from the Keycloak admin console.** The console is showing the `master` realm. Switch to `soilhive`, see [Keycloak admin console](#keycloak-admin-console).
- **Can't log in to SoilHive as `admin`, or as a user you created.** SoilHive only accepts users of the `soilhive` realm. `admin`, and any user created while the console showed `master`, belong to the wrong realm: create the user in `soilhive` instead, following [Adding a SoilHive user](#adding-a-soilhive-user). If a `soilhive` user still can't log in, check its **Credentials** tab has a password.
- **Logged in, but no Admin console option.** The user has no `data-admin` or `super-admin` role, see step 3 of [Adding a SoilHive user](#adding-a-soilhive-user).
- **Backend container exits on startup with `ECONNREFUSED` to Postgres.** On a fresh `docker compose up -d`, the `backend` service can start before `postgis` is actually ready to accept connections (`depends_on` only waits for the container to start, not for the database to be reachable). Run `docker compose up -d backend` again to restart just that service once Postgres is up.
- **Login redirects to an error page, or Keycloak rejects the redirect URI.** This usually means the frontend isn't reachable at `http://localhost:3000` (e.g. you changed the published port). Update `OIDC_REDIRECT_URI`, `OIDC_POST_LOGOUT_REDIRECT_URI`, and `OIDC_SILENT_REDIRECT_URI` in `docker-compose.yml`, and `redirectUris` in [quickstart-sample-data/soilhive-realm.json](../quickstart-sample-data/soilhive-realm.json), to match — then recreate the `keycloak` container so the change takes effect (existing realm data isn't overwritten by the import, only by dropping the `postgis_data` volume).
- **One of the ports (`3000`, `4001`, `5432`, `8080`) is already in use.** Stop whatever else is using it, or change the left-hand side of the corresponding `ports:` mapping in `docker-compose.yml` (only the frontend's port also requires the OIDC redirect URI updates above).
- **Starting over.** `docker compose down -v` removes containers and the Postgres volume (which also holds the Keycloak realm data), so the next `docker compose up -d` starts completely fresh, including re-importing the `soilhive` realm.

## Next steps

- [Authentication](authentication.md): authentication modes and configuration in more depth
- [Keycloak setup](keycloak-setup.md): how the `soilhive` realm/client were built, or how to set up your own
- [Frontend](frontend.md) / [Backend](backend.md): running and developing each service outside of Docker
- [Data Management Portal](loading-data/1-datasets-publication.md): the full data upload/harmonization/publication workflow, with per-data-type guides for [vector](loading-data/1a-loading-vector-data.md) and [raster](loading-data/1b-loading-raster-data.md)
- [Map based filters](map-based-filters.md): configuring the map's filter options
- [Bare metal install](bare-metal-install.md): running the platform without containers
