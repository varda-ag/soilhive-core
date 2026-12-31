# Environment configuration

## Storage

Storage is configured using environment variables.

### Local filesystem (default)

```
STORAGE_MODE=local
LOCAL_STORAGE_ROOT_FOLDER=/tmp/soilhive-storage
```

### S3 compatible storage

Please follow [AWS guide](https://docs.aws.amazon.com/cli/v1/userguide/cli-configure-envvars.html) to setup environment variables related to S3 access control. The AWS SDK v3 for JavaScript/TypeScript uses a credentials provider chain to authenticate the S3 client.

```
STORAGE_MODE=s3
S3_STORAGE_REGION=...
S3_STORAGE_BUCKET=...
S3_STORAGE_ROOT_FOLDER=...
```

Additionally, these variables control multipart uploads (via `@aws-sdk/lib-storage`'s `Upload`):
- `S3_STORAGE_PART_SIZE_MB` (default `64`): size of each part, in MB. Values below S3's 5MB minimum fall back to the default. A larger part size means fewer parts — and fewer round trips — for a given file size.
- `S3_STORAGE_QUEUE_SIZE` (default `4`): number of parts uploaded concurrently per file.

Per-upload memory use is bounded by `queueSize × partSize`; size these together against your available memory and expected concurrent-upload count, not independently.

### Upload size limit

- `MAX_UPLOAD_SIZE_MB` (default `5000`): maximum size of an uploaded file, in MB, sized for global map-based filter rasters (`docs/adr/0067`). Applies to `POST /files` and `POST /frontend/logo`, though a logo is also capped at 5 MB — see `docs/adr/0029`. A reverse proxy in front of the backend needs a body limit at least this large.

## Plugin tokens

A plugin's frontend calls its own **Plugin Backend** straight from the browser. For a signed-in user, the host first asks the core for a **Plugin token** (`POST /plugins/{pluginId}/token`), which that backend checks against `GET /.well-known/plugin-jwks.json` and may send back to the core to read data as the user (`docs/adr/0065`). Leave either of the first two variables unset and no Plugin token is minted: a signed-in user's calls to a Plugin Backend then fail with `503` before they are sent, and only an anonymous visitor's go out, without a token.

- `PLUGIN_TOKEN_SECRET`: the secret the Plugin token key is derived from, at least 32 characters (`openssl rand -hex 32`). Keep it in a secret store. It is deliberately not `SELF_SIGNING_SECRET`: anyone who knows it can mint a Plugin token for any user. Rotating it rotates the key, so Plugin Backends refuse the tokens in use, and the host gets new ones on the 401.
- `CORE_PUBLIC_URL`: this API's public base URL, the same value as the frontend's `BACKEND_BASE_URL` (e.g. `https://api.soilhive.example/api/v1`). It is every Plugin token's `iss`, and Plugin Backends find the key set under it, so they set their `SOILHIVE_CORE_URL` to the same value. Must be an `http(s)` URL with no credentials, query or fragment.
- `PLUGIN_TOKEN_ADMIN_PLUGINS` (optional): a comma-separated list of pluginIds whose Plugin tokens keep the user's `super-admin` and `data-admin` scopes. The tokens stay read-only. Checked on every call, so removing a plugin takes effect at the next restart, tokens already minted included.

Minting is limited, per process, to 30 tokens a minute per Subject and plugin, and 120 a minute per Subject across all plugins: any well-formed pluginId is accepted.

## Email

**Notification Emails**, the ones the platform sends by itself, go out over SMTP. A deployment can send them only with both `SMTP_HOST` and `APP_BASE_URL` set; without them, everything else works the same.

- `SMTP_HOST`: the mail server.
- `SMTP_PORT` (default `587`): its port. `465` uses TLS from the start. On any other port, the connection moves to TLS (STARTTLS) before the sign-in.
- `SMTP_REQUIRE_TLS` (default `true`): refuse a mail server that offers no TLS, before the password or the email is sent. Such a server usually answers with a 5xx, so the emails fail at once and are not retried. Only the value `false` turns the check off: the connection then uses TLS if the server offers it, and otherwise sends everything unencrypted, password included. Use it for Mailpit, or a mail server inside your own network. It doesn't turn off the check of the server's certificate: for one signed by your own authority, point `NODE_EXTRA_CA_CERTS` at that authority's certificate.
- `SMTP_USER`, `SMTP_PASSWORD` (optional): the sign-in for the mail server. Leave `SMTP_USER` unset for a server that needs none. Keep the password in a secret store.
- `SMTP_FROM`: the From address of every email, such as `SoilHive <no-reply@soilhive.example>`. It must be one the mail server may send as (SPF/DKIM). Without an address here, every email fails.
- `APP_BASE_URL`, `APP_BASE_PATH`: the origin and the path the app is served under. Give them the same values as on the frontend (`docs/adr/0084`): the backend builds the links in emails from them, and names the deployment by the host.

Emails are sent by the [`notification-email`](async.md#notification-email) job. A super-admin can check these settings with `POST /email-test`, which sends a sample email to their own address and returns the mail server's answer within about 10 seconds. In password mode that address is made up (`super-admin@localhost`), so the answer shows whether the mail server takes the email, but nobody gets it. `GET /email-settings` says in `can_send` whether this deployment can send email: `false` without `SMTP_HOST`, a usable `APP_BASE_URL` or an address in `SMTP_FROM`. `POST /email-test` then answers a 409 Conflict.

## HTTP server

- `JSON_PAYLOAD_LIMIT` (default `100kb`): the largest JSON body the server takes. A larger one gets a 413 Payload Too Large. Set it to `4MB`: a save of the email settings holds every changed Email Template, up to 100,000 characters each.
- `REQUEST_TIMEOUT_MS` (default `43200000`, 12 hours): how long the server keeps a request open before terminating it (`server.requestTimeout`). Node's own default is 5 minutes, which a large or slow-network file upload can exceed well before the client finishes sending data, failing the request with a 408 rather than a storage or application error.
- `ACCOUNT_DELETION_TIMEOUT_MS` (default `10000`): how long `DELETE /me` may take before it rolls back with a 503 Service Unavailable (ADR 0097). Keep it below the timeout of any proxy in front of the server. The log lines `Account deleted` and `Account not deleted` say how long each step took, and the second one names the step it stopped at.

## Asynchronous jobs

[pg-boss](https://github.com/timgit/pg-boss) is used to manage long running jobs. Following environment variables are used to manage concurrency:
- `JOB_LOCAL_CONCURRENCY`: Number of workers to spawn for each queue (per-node). Each worker polls and processes jobs independently
- `JOB_GROUP_CONCURRENCY`: Limit concurrent jobs per group globally across all nodes (database tracking). Coordinates across distributed deployments via database queries.

More information is available in `pg-boss` website.

`export` only:
- `EXPORT_LIMITS_CHECK_TIMEOUT_MS` (default `5000`): how long `POST /jobs` counts an Export's Observations and Raster Layers to refuse one over its limits. Past it the Export is enqueued and the job judges it (ADR 0070).

The `data-requests` and `soil-indexes` jobs ignore `JOB_LOCAL_CONCURRENCY` and set their own:
- `DATA_REQUESTS_CONCURRENCY` (default `5`): `data-requests` jobs per node. **Read this together with `DATA_REQUESTS_WORK_MEM`** — each concurrent job asks Postgres for that much sort memory, several times over, so raising one without lowering the other multiplies the database's memory use. Per node: nothing sets a pg-boss group key, so `JOB_GROUP_CONCURRENCY` does not bound the total across pods.
- `DATA_REQUESTS_WORK_MEM` (default `128MB`): `work_mem` for the data-request aggregation queries. Lower values spill to disk sooner but let more jobs run at once.
- `SOIL_INDEXES_CONCURRENCY` (default `1`): `soil-indexes` jobs per node. One at a time until a real soil index exists and its cost is known.

Shared by both, since both resolve their aggregation areas the same way:
- `MAX_AGGREGATION_UNITS` (default `2000`): most aggregation areas a single job will report on. The job fails above this rather than dropping areas. `DATA_REQUESTS_MAX_UNITS` is the deprecated former name and is still honoured.
- `MAX_RASTER_UNIT_PIXELS` (default `250000`): most pixels of a map-based filter a job reads over the bounding box of its area of interest when the areas come from `unit_raster_filter_id` (ADR 0086). The finest overview level under this is used, so a larger or more spread-out area of interest gets coarser areas. The job fails when even the coarsest level is over it. Lowering it trades accuracy for speed.

`soil-indexes` only:
- `SOIL_INDEX_MOCK_SCORES` (default `50000`): points the mock `crea-index` generates per run. The test environment sets `500`.
- `MOCK_SOIL_INDEX_DATA` (optional): http(s) URL of a CSV the mock `crea-index` scores from instead of random points. It is downloaded on every run, and each row inside the areas becomes one score. Columns are read by position and the header must match the reference columns exactly (`MOCK_SOIL_INDEX_COLUMNS` in `mockSoilIndexData.ts`). An unreadable or invalid file fails the run. The query string is never logged, so a pre-signed URL is safe. `SOIL_INDEX_MOCK_SCORES` is ignored while this is set.

Soil index map tiles (ADR 0043). Budgets count vertices, so a point costs one and a polygon its ring length:
- `TILES_AGGREGATION_MAX_VERTICES` (default `1000`): most vertices a tile may hold before it shows grid cells instead of scored geometries. Fixed per run when the run is written, so a change affects later runs only.
- `TILES_PRERENDER_MIN_VERTICES` (default `20000`): tiles holding more are rendered ahead of time by `soil-index-tiles`; the rest are cut on request.
- `TILES_PRERENDER_MAX_TILES` (default `5000`): most tiles pre-rendered for one run. Above it the remaining heavy tiles are cut on request.
- `TILES_CONCURRENCY` (default `10`): tile queries running at once per node, so map panning cannot take every connection from the pool.

`data-requests` only:
- `DATA_REQUESTS_MAX_CELLS` (default `200000`): budget for a `descriptive` or `correlation` result, in `overall` + `results` rows. Above it the job fails before aggregating.
- `DATA_REQUESTS_MAX_CORRELATION_POINTS` (default `500000`): budget for a `correlation` result, in points sent over all `results` rows (each row sends at most `max_points`). Above it the job fails before the statistics (docs/adr/0076).
- `DATA_REQUESTS_MAX_CLASS_ENTRIES` (default `1000000`): budget for a `class-distribution` result, in rows × (classes + 1). Above it the job fails before aggregating; nothing is truncated.
- `DATA_REQUESTS_STATEMENT_TIMEOUT_MS` (default `1800000`, 30 minutes): statement timeout for the aggregation queries.

## Debugging

- `DEBUG_QUERY_LOG` (default `false`): writes every query of a request, parameters inlined, to one `.sql` file in `/tmp`.
- `DEBUG_READ_ONLY` (default `false`): for pointing a local backend at a database it must not change, such as production. Every session is opened with `default_transaction_read_only=on`, so Postgres rejects any write. Startup skips migrations, pg-boss, the vocabulary sync and the cache-epoch watcher. No jobs run, the job endpoints fail, and the query cache expires on TTL only. Never set it on a deployment.
