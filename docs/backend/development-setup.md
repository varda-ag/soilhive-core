# Backend development setup

1. Install and start Docker daemon
2. Install [GDAL](https://gdal.org/en/stable/download.html)
3. Copy `.env-example` to `.env` and set proper values (defaults are provided)
4. Install `node` version 24
5. Install dependencies with `npm i`
6. Test with `npm run test`
7. Run with `npm run dev`

### Useful commands

```
# Build the application
npm run build

# Run the compiled app
npm run start

# Run the dev environment with nodemon
npm run dev

# Run tests in watch mode
npm run test:watch
```

Application will start at http://localhost:4001

### Seeing the emails it sends

[docker-compose-dev.yml](../../docker-compose-dev.yml) starts Mailpit, which catches every email and shows it at http://localhost:8025, so nothing reaches a real inbox. In `.env`, set `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_REQUIRE_TLS=false` (this Mailpit has no TLS), any address as `SMTP_FROM`, and `APP_BASE_URL`.

### Working with the database

Every request is wrapped around a transaction. It will be automatically committed or rolled back depending on request status code:

```
if (res.statusCode >= 200 && res.statusCode < 400) {
  await queryRunner.commitTransaction();
} else {
  await queryRunner.rollbackTransaction();
}
```

It is also rolled back when the caller disconnects before the response. The request's code may still be running then, so its next query is refused with an error. Work that does not go through `req.customData.entityManager`, such as most queued jobs or a file in storage, is not undone.

As an example, let's say we want to add a `Location` to the database:

```
const location = new Location();
location.coordinates = { type: "Point", coordinates: [0.0098, 51.4934] };
```

To run the query inside the request transaction:

```
const repo = req.customData.entityManager.getRepository(Location);
await repo.save(location);
```

To run the query independently:

```
import { getEntityManager } from "../../src/utils/data-source";

const entityManager = await getEntityManager();
const repo = await entityManager.getRepository(Location);
const saved = await repo.save(location);
```

### Migrations

TypeORM provides a built in CLI tool to work with migrations.
The tool is written in JavaScript, so migrations needs to be run from `dist` folder after transpile step.
That is why a separate database connection is defined in `src/utils/migrations-data-source.ts`.

Migration commands:

```
# Transpile (do this before working with migrations)
npm run build

# Creating a new (empty) migration
npm run typeorm migration:create src/migrations/MyNewMigration

# Generating "init" migration from current DB schema
npm run typeorm migration:generate -- CreateSchema -d dist/utils/migrations-data-source.js

# Applying migrations
npm run typeorm migration:run -- -d dist/utils/migrations-data-source.js

# Reverting migrations
npm run typeorm migration:revert -- -d dist/utils/migrations-data-source.js
```
