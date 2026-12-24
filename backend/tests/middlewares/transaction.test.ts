import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { EntityManager, QueryFailedError } from 'typeorm';
import type { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { errorMiddleware } from '../../src/middlewares/error';
import { loggingMiddleware } from '../../src/middlewares/logging';
import { transactionMiddleware } from '../../src/middlewares/transaction';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { log } from '../../src/utils/logger';
import { sleep } from '../../src/utils/utils';
import { onTransactionEnd } from '../helper';

type Handler = (manager: EntityManager, res: Response) => Promise<unknown>;

const REFUSED = /Query refused/;

describe('transactionMiddleware', () => {
  let server: http.Server;
  let caller: http.ClientRequest;
  let handler: Handler;
  let beforeTransaction: (res: Response) => Promise<void>;
  let driver: PostgresDriver;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  beforeAll(async () => {
    process.on('unhandledRejection', onUnhandled);
    const app = express();
    app.use(loggingMiddleware);
    app.use(async (_req, res, next) => {
      await beforeTransaction(res);
      next();
    });
    app.use(transactionMiddleware);
    app.use((req, res) => handler(req.customData.entityManager, res));
    app.use(errorMiddleware);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  });

  afterAll(async () => {
    process.off('unhandledRejection', onUnhandled);
    await new Promise(resolve => server.close(resolve));
  });

  beforeEach(async () => {
    beforeTransaction = async () => {};
    driver = (await getDataSource()).driver as PostgresDriver;
    unhandled.length = 0;
  });

  // Whatever a request did, its connection is back in the pool, with no transaction left open on it
  afterEach(async () => {
    jest.restoreAllMocks();
    await connectionsReturned();
    const { _clients: clients } = driver.master as { _clients: { getTransactionStatus: () => string }[] };
    expect(clients.map(client => client.getTransactionStatus()).filter(status => status !== 'I')).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  const connectionsReturned = async () => {
    for (let i = 0; i < 1000 && driver.connectedQueryRunners.length > 0; i++) await sleep(10);
    expect(driver.connectedQueryRunners).toHaveLength(0);
  };

  /** Resolves to the status code, or to nothing when the connection dropped. */
  const call = (method: string): Promise<number | undefined> =>
    new Promise(resolve => {
      const { port } = server.address() as AddressInfo;
      caller = http.request({ host: '127.0.0.1', port, method, agent: false }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      caller.on('error', () => resolve(undefined));
      caller.end();
    });

  /** Sends a request that `run` answers, and waits until `run` and the request's transaction are over. */
  const send = async (method: string, run: Handler) => {
    const handled = new Promise<void>(resolve => {
      handler = (manager, res) => run(manager, res).finally(resolve);
    });
    const status = await call(method);
    await handled;
    await connectionsReturned();
    return status;
  };

  /** The caller goes away. Resolves once the server knows. */
  const drop = async (res: Response) => {
    const closed = once(res, 'close');
    caller.destroy();
    await closed;
  };

  const write = (manager: EntityManager, id: string) =>
    manager.query(`INSERT INTO jsonstorage (id, data) VALUES ($1, '{}')`, [id]) as Promise<unknown>;

  /** Writes one row after the other, whatever Postgres answers, until the query runner takes no more. */
  const keepWriting = async (manager: EntityManager, name: string): Promise<never> => {
    for (let i = 0; ; i++) {
      try {
        await write(manager, `${name}-${i}`);
      } catch (error) {
        if (!(error instanceof QueryFailedError)) throw error;
      }
    }
  };

  const saved = async (): Promise<string[]> =>
    (await (await getEntityManager()).query('SELECT id FROM jsonstorage ORDER BY id')).map((row: { id: string }) => row.id);

  const clientOf = (manager: EntityManager): Promise<PoolClient> => manager.queryRunner!.connect();

  describe('when the connection drops', () => {
    it.each<[string, (manager: EntityManager, res: Response, run: () => void) => void | Promise<void>]>([
      ['before the rollback', (_manager, res, run) => void res.on('close', run)],
      ['while the rollback runs', (manager, _res, run) => onTransactionEnd(manager.queryRunner!, 'ROLLBACK', 'sent', run)],
      ['before the connection is released', (manager, _res, run) => onTransactionEnd(manager.queryRunner!, 'ROLLBACK', 'done', run)],
    ])('refuses a write sent %s', async (_moment, at) => {
      let late: Promise<unknown> | undefined;
      await send('POST', async (manager, res) => {
        await write(manager, 'first');
        const second = new Promise(resolve => at(manager, res, () => resolve(write(manager, 'second'))));
        late = second;
        await drop(res);
        await second;
      });

      expect(await saved()).toEqual([]);
      await expect(late).rejects.toThrow(REFUSED);
    });

    it('saves nothing of several writers that carry on', async () => {
      let outcomes: PromiseSettledResult<never>[] = [];
      await send('POST', async (manager, res) => {
        const writers = Promise.allSettled(['a', 'b', 'c'].map(name => keepWriting(manager, name)));
        await write(manager, 'first');
        await drop(res);
        outcomes = await writers;
      });

      expect(await saved()).toEqual([]);
      expect(outcomes).toEqual(
        Array(3).fill({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(REFUSED) }) }),
      );
    });

    it('cancels the running write, and saves nothing of a handler that catches that and carries on', async () => {
      let cancelled: unknown;
      await send('POST', async (manager, res) => {
        const { processID } = (await clientOf(manager)) as unknown as { processID: number };
        const slow = write(manager, 'first').then(() =>
          manager.query(`INSERT INTO jsonstorage (id, data) SELECT 'slow', '{}' FROM pg_sleep(30)`),
        );
        const carriesOn = slow.catch(error => {
          cancelled = error;
          return keepWriting(manager, 'late');
        });
        const running = `SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'`;
        while ((await (await getEntityManager()).query(running, [processID])).length === 0) await sleep(10);
        await Promise.all([drop(res), carriesOn.catch(() => {})]);
      });

      expect(String(cancelled)).toMatch(/canceling statement due to user request/);
      expect(await saved()).toEqual([]);
    });

    it('rolls back the whole transaction from inside a nested one, and the next request saves only its own', async () => {
      let first: PoolClient | undefined;
      let next: PoolClient | undefined;
      await send('POST', async (manager, res) => {
        first = await clientOf(manager);
        await write(manager, 'outer');
        await manager.transaction(async nested => {
          await write(nested, 'inner');
          await drop(res);
          await connectionsReturned();
        });
      });
      const status = await send('POST', async (manager, res) => {
        next = await clientOf(manager);
        await write(manager, 'next');
        res.sendStatus(201);
      });

      expect(status).toBe(201);
      expect(next === first).toBe(true);
      expect(await saved()).toEqual(['next']);
    });

    it.each(['GET', 'POST'])('does not start a %s whose caller left before the transaction began', async method => {
      const run = jest.fn<Handler>(async (manager, res) => {
        await write(manager, 'first');
        res.sendStatus(200);
      });
      handler = run;
      const released = once(driver.master as Pool, 'release', { signal: AbortSignal.timeout(10_000) });
      beforeTransaction = drop;
      await call(method);
      await released;
      await connectionsReturned();

      expect(run).not.toHaveBeenCalled();
      expect(await saved()).toEqual([]);
    });

    it('saves everything when it drops during the COMMIT', async () => {
      let releases = 0;
      const countRelease = () => releases++;
      (driver.master as Pool).on('release', countRelease);
      await send('POST', async (manager, res) => {
        await write(manager, 'first');
        await write(manager, 'second');
        const dropped = new Promise<void>(resolve => onTransactionEnd(manager.queryRunner!, 'COMMIT', 'sent', () => resolve(drop(res))));
        res.sendStatus(201);
        await dropped;
      });
      (driver.master as Pool).off('release', countRelease);

      expect(releases).toBe(1);
      expect(await saved()).toEqual(['first', 'second']);
    });

    it.each(['GET', 'POST'])('answers and logs nothing for a %s', async method => {
      const logs = (['info', 'warn', 'error'] as const).map(level => jest.spyOn(log, level));
      const consoleError = jest.spyOn(console, 'error');
      let response: Response | undefined;
      await send(method, async (manager, res) => {
        response = res;
        await drop(res);
        await manager.query('SELECT 1');
      });
      await sleep(20);

      expect(response!.headersSent).toBe(false);
      expect(response!.statusCode).toBe(200);
      for (const spy of [...logs, consoleError]) expect(spy).not.toHaveBeenCalled();
    });
  });

  it.each(['GET', 'POST'])('survives a database connection lost during a %s', async method => {
    await send(method, async (manager, res) => {
      const { processID } = (await clientOf(manager)) as unknown as { processID: number };
      await (await getEntityManager()).query('SELECT pg_terminate_backend($1)', [processID]);
      await expect(manager.query('SELECT 1')).rejects.toThrow();
      res.sendStatus(500);
    });
    await sleep(20);
  });

  it('saves nothing of parallel work that goes on after an error response', async () => {
    let late: Promise<unknown> | undefined;
    const status = await send('POST', async manager => {
      late = keepWriting(manager, 'late');
      late.catch(() => {});
      await write(manager, 'first');
      throw new Error('one of them failed');
    });

    expect(status).toBe(500);
    expect(await saved()).toEqual([]);
    await expect(late).rejects.toThrow(REFUSED);
  });

  it('commits before it answers', async () => {
    const status = await send('POST', async (manager, res) => {
      await write(manager, 'first');
      res.sendStatus(201);
    });

    expect(status).toBe(201);
    expect(await saved()).toEqual(['first']);
  });

  it('answers normally when the handler goes on after its answer', async () => {
    const status = await send('POST', async (manager, res) => {
      await write(manager, 'first');
      res.sendStatus(201);
      await manager.query('SELECT 1');
    });

    expect(status).toBe(201);
    expect(await saved()).toEqual(['first']);
  });
});
