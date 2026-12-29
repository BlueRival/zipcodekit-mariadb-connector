// The connector against a real MariaDB: the test kit of the core, then what is particular to
// MariaDB.

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'vitest';
import { createConnection } from 'mysql2/promise';
import { z } from 'zod';
import type { Batch, Connector, MultiPolygon } from 'zipcodekit';
import { databaseTests } from 'zipcodekit/test-kit';
import { connect } from '../../src/connector.ts';
import { atQuery, nearQuery, sql, target, url, zips } from './target.ts';

describe('the test kit', () => {
  for (const { name, run } of databaseTests(target)) {
    it(name, run);
  }
});

const points = (...list: readonly string[]): Batch => ({
  part: 'points',
  records: list.map((zip, index) => ({
    zip,
    // A grid of 200 in a row, a tenth of a degree apart.
    lon: (index % 200) / 10,
    lat: Math.floor(index / 200) / 10,
    landM2: 1,
    waterM2: 0,
    tags: ['standard'],
  })),
});

async function using(
  work: (connector: Connector) => Promise<void>,
): Promise<void> {
  const connector = await target.connect();
  try {
    await work(connector);
  } finally {
    await connector.close();
  }
}

async function load(batch: Batch): Promise<void> {
  await using(async connector => {
    const { part } = batch;
    await connector.prepare([part]);
    const started = await connector.begin({ year: 2030, parts: [part] });
    await started.write(batch);
    try {
      await started.commit();
    } catch (caught) {
      await started.rollback();
      throw caught;
    }
  });
}

const ALL = 'SELECT zip FROM zipcodekit_points ORDER BY zip';

const hasCode =
  (code: string) =>
  (error: Readonly<Error>): boolean =>
    'code' in error && error.code === code;

beforeEach(async () => {
  await target.reset();
});

// As many as there are ZIPs: MariaDB reads a small table without its index.
const list = Array.from({ length: 30_000 }, (_, index) =>
  String(index).padStart(5, '0'),
);

const indexOf = async (query: string): Promise<string | null> => {
  const [row] = z
    .tuple([z.object({ key: z.string().nullable() })])
    .parse(await sql(`EXPLAIN ${query}`, { lon: 5, lat: 5, meters: 2000 }));
  return row.key;
};

const square = (lon: number): MultiPolygon => ({
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [lon, 0],
        [lon + 0.01, 0],
        [lon + 0.01, 0.01],
        [lon, 0.01],
        [lon, 0],
      ],
    ],
  ],
});

describe('the queries of the README', () => {
  it('find ZIPs near a point with the index', async () => {
    await load(points(...list));
    assert.equal(await indexOf(nearQuery), 'shape');
    const near = await zips(nearQuery, { lon: 5, lat: 5, meters: 12_000 });
    assert.equal(near[0], '10050');
    assert.deepEqual(
      new Set(near),
      new Set(['09850', '10049', '10050', '10051', '10250']),
    );
  });

  it('find the ZIP at a point with the index', async () => {
    await load({
      part: 'boundaries',
      records: list.map((zip, index) => ({
        zip,
        geometry: square((index % 17_000) / 100),
      })),
    });
    assert.equal(await indexOf(atQuery), 'shape');
  });
});

const inDenver = (zip: string, name: string) => ({
  zip,
  county: '08031',
  name,
  state: 'CO',
  landM2: 1,
  waterM2: 0,
});

describe('a load', () => {
  it('locks the tables only for the rows that differ', async () => {
    const names = 'SELECT CONCAT(zip, name) AS zip FROM zipcodekit_counties';
    await load({
      part: 'counties',
      records: [
        inDenver('00001', 'Lasalle'),
        inDenver('00002', 'Same'),
        inDenver('00003', 'Gone'),
      ],
    });
    // Every write to a live table that the load makes.
    await sql('CREATE TABLE writes (zip char(5))');
    for (const event of ['UPDATE', 'DELETE']) {
      await sql(
        `CREATE TRIGGER on_${event} BEFORE ${event} ON zipcodekit_counties FOR EACH ROW INSERT INTO writes VALUES (OLD.zip)`,
      );
    }
    await load({
      part: 'counties',
      records: [inDenver('00001', 'LaSalle'), inDenver('00002', 'Same')],
    });
    assert.deepEqual(await zips(names), ['00001LaSalle', '00002Same']);
    assert.deepEqual(await zips('SELECT zip FROM writes ORDER BY zip'), [
      '00001',
      '00003',
    ]);
  });

  it('gives up when a transaction of another program holds the tables', async () => {
    await load(points('00001'));
    const other = await createConnection({ uri: url() });
    await other.query('START TRANSACTION');
    await other.query(ALL);
    await assert.rejects(load(points('00002')), hasCode('in_use'));
    await other.end();
    assert.deepEqual(await zips(ALL), ['00001']);
  }, 30_000);
});

describe('the tables of version 0.4', () => {
  it('get the tags at the next load, and stay in place', async () => {
    await sql(
      `CREATE TABLE zipcodekit_years (part varchar(100) PRIMARY KEY, year int NOT NULL) COMMENT = 'zipcodekit layout 1';
      INSERT INTO zipcodekit_years VALUES ('points', 2026);
      CREATE TABLE zipcodekit_points (zip char(5) PRIMARY KEY, lon double NOT NULL, lat double NOT NULL, land_m2 bigint NOT NULL, water_m2 bigint NOT NULL, point point NOT NULL, SPATIAL INDEX shape (point)) COMMENT = 'zipcodekit layout 1';
      INSERT INTO zipcodekit_points VALUES ('00000', 0, 0, 1, 0, POINT(0, 0));
      CREATE VIEW mine AS SELECT zip FROM zipcodekit_points`,
    );
    await load(points('00000', '00001'));
    assert.deepEqual(await target.queries.tags('00000'), ['standard']);
    assert.deepEqual(await zips('SELECT zip FROM mine ORDER BY zip'), [
      '00000',
      '00001',
    ]);
  });
});

describe('connect', () => {
  it('says that the connection cannot be encrypted with a trusted certificate', async () => {
    const strict = new URL(url());
    strict.search = '?ssl={}';
    await assert.rejects(connect(strict.href), hasCode('unreachable'));
  });

  it('says that the address names no database', async () => {
    const unnamed = new URL(url());
    unnamed.pathname = '/';
    const connector = await connect(unnamed.href);
    await assert.rejects(connector.prepare(['points']), hasCode('denied'));
    await connector.close();
  });
});
