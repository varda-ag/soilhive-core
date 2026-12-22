# Docker Compose from a clone

The repository's [docker-compose.yml](../docker-compose.yml) builds the backend and frontend from your checkout, and signs people in through a local Keycloak with demo users. Use it to run your own changes in containers, or to try per-person access. To try SoilHive without a clone, use the [Quickstart](quickstart.md).

## Prerequisites

- A clone of this repository
- [Docker](https://docs.docker.com/get-docker/) with the Compose plugin (`docker compose`)
- Free ports `3000` (frontend), `4001` (backend), `5432` (Postgres) and `8080` (Keycloak)

## Start the stack

From the root of the clone:

```
docker compose up -d --build
```

`--build` rebuilds the backend and frontend images from your checkout: use it again after changing the code. This starts four containers:

- **postgis**: PostgreSQL with PostGIS.
- **keycloak**: the identity provider. On first boot it imports a `soilhive` realm with demo users, see [Demo user accounts](#demo-user-accounts).
- **backend** and **frontend**: built from your checkout.

Entry points:

- Frontend: http://localhost:3000/
- Backend API docs: http://localhost:4001/docs/
- Keycloak admin console: http://localhost:8080/admin/master/console/ (Keycloak administration only, see [Keycloak admin console](#keycloak-admin-console))

`docker compose down` stops the stack; add `-v` to also delete the `postgis_data` volume, which holds both the database and the Keycloak realm.

> Uploaded and exported files are kept inside the backend container, so they are lost each time it is recreated, for example by `--build`. The database still lists them. Start over with `docker compose down -v` if that gets in the way.

[docker-compose-dev.yml](../docker-compose-dev.yml) starts only Postgres, Keycloak (with no realm) and [Mailpit](https://mailpit.axllent.org/), which catches the emails the backend sends, for running the backend and frontend outside Docker, see [Backend](backend.md) and [Frontend](frontend.md).

## Configuration

All settings are in the `environment:` block of each service in `docker-compose.yml`. Beyond those of the [Quickstart](quickstart.md#configuration):

| Variable(s)                                                                                                                                         | Service  | Purpose                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_JWKS_URL`, `OIDC_REDIRECT_URI`, `OIDC_POST_LOGOUT_REDIRECT_URI`, `OIDC_SILENT_REDIRECT_URI`, `OIDC_SCOPE` | backend  | Point the platform at the local Keycloak `soilhive` realm and client. See [Authentication](authentication.md). |
| `KEYCLOAK_ADMIN`, `KEYCLOAK_ADMIN_PASSWORD`                                                                                                         | keycloak | Master realm admin, for Keycloak only (not a SoilHive login).                                                  |

> **These are demo credentials.** This stack is not meant to be exposed publicly: see [Production install with Docker](production-install.md).

`OIDC_JWKS_URL` uses the Docker hostname `keycloak:8080`, because the backend container fetches it. The other `OIDC_*` values use `localhost`, because they are handed to your browser. If you change the frontend's port, also change the three redirect URIs and the `redirectUris` in [quickstart-sample-data/soilhive-realm.json](../quickstart-sample-data/soilhive-realm.json), or login fails, see [Troubleshooting](#troubleshooting).

## Demo user accounts

On first boot Keycloak imports the `soilhive` realm from [quickstart-sample-data/soilhive-realm.json](../quickstart-sample-data/soilhive-realm.json), with an OIDC client and three users. The import runs once per Postgres volume: restarting doesn't reset or duplicate it.

| Username      | Password   | Email                        | Role                                  |
| ------------- | ---------- | ---------------------------- | ------------------------------------- |
| `user`        | `password` | `user@soilhive.local`        | none: signed in, but no Admin console |
| `data-admin`  | `password` | `data-admin@soilhive.local`  | `data-admin`                          |
| `super-admin` | `password` | `super-admin@soilhive.local` | `super-admin`                         |

The roles work as in the [Quickstart](quickstart.md#signing-in), and its [walkthrough](quickstart.md#walkthrough-exploring-the-platform) works here too: sign in with a username instead of a bare password.

## Per-person access

Unlike the Quickstart, this stack signs people in by email, so a private dataset can be granted to someone:

1. As `data-admin`, publish a dataset as **Private dataset**. In the **Who can access this dataset** panel, enter `user@soilhive.local` under **Enter email/s**, click **Add**, then **Publish**. Access is granted by email, so this works before that person has ever signed in.
2. Log out and log in as `user`: the dataset can be previewed and downloaded.
3. Log out: an anonymous visitor sees the metadata only.

## Keycloak admin console

Keycloak holds two realms, each with its own users:

| Realm      | Users                                    | Used for                                                       |
| ---------- | ---------------------------------------- | -------------------------------------------------------------- |
| `master`   | `admin` / `admin_password`               | Administering Keycloak itself. **Cannot log in to SoilHive.**  |
| `soilhive` | the [demo accounts](#demo-user-accounts) | Logging in to SoilHive (`OIDC_AUTHORITY` points to this realm) |

Sign in to http://localhost:8080/admin/master/console/ as `admin`. The console opens on `master`, where the demo users don't exist: switch to `soilhive` (**Manage realms** → `soilhive`), or go straight to http://localhost:8080/admin/master/console/#/soilhive/users.

### Adding a SoilHive user

With the `soilhive` realm selected:

1. **Users** → **Add user**. Fill in username, email, first and last name. Dataset access grants match on the email.
2. **Credentials** tab → **Set password**. Turn **Temporary** off, or the user must change it on first login.
3. Optional: **Role mapping** tab → **Assign role** → **Client roles**, then pick `data-admin` or `super-admin` of the `soilhive` client. Without a role the user can log in but doesn't get the **Admin console**.

Users created in `master` can't log in to SoilHive.

## Troubleshooting

- **Demo users are missing from the Keycloak admin console.** The console is showing `master`. Switch to `soilhive`, see [Keycloak admin console](#keycloak-admin-console).
- **Can't log in to SoilHive as `admin`, or as a user you created.** Only users of the `soilhive` realm can. Create the user there, following [Adding a SoilHive user](#adding-a-soilhive-user), and check its **Credentials** tab has a password.
- **Logged in, but no Admin console.** The user has no `data-admin` or `super-admin` role, see step 3 of [Adding a SoilHive user](#adding-a-soilhive-user).
- **Login redirects to an error page, or Keycloak rejects the redirect URI.** The frontend isn't at `http://localhost:3000`. Update the three `OIDC_*_URI` values in `docker-compose.yml` and `redirectUris` in the realm file, then `docker compose down -v` and start again: the realm is only imported into an empty volume.
- **A port is already in use.** Change the left side of that `ports:` mapping. Only the frontend's port also needs the redirect URI changes above.
