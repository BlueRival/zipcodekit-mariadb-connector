// One load. Records go into tables of their own first. The commit brings the live tables in
// line with them in one transaction, row by row: a table is never replaced, so foreign keys
// that point at it stay as they are.
//
// The live tables are locked for that long. Without the lock, a search with the spatial index
// of MariaDB finds some rows twice while they change. Every search waits for the lock, so the
// rows are compared before it, and only those that differ are touched under it.

import { z } from 'zod';
import type { Dataset, Load, Part } from 'zipcodekit';
import type { Database } from './database.ts';
import { loading, SAME, SHAPES, YEARS } from './layout.ts';
import type { Names } from './names.ts';

const insertRecords = (part: Part): string => {
  const { columns, values, record } = SHAPES[part];
  return `INSERT INTO ${loading(part)} (${columns.join(', ')}) SELECT ${values} FROM JSON_TABLE(?, '$[*]' COLUMNS (${record})) AS r`;
};

const sameKey = ({ live }: Names, part: Part): string =>
  SHAPES[part].key
    .map(column => `${loading(part)}.${column} = ${live(part)}.${column}`)
    .join(' AND ');

// Bytes, because text also equals the same text in other letter case.
const markSame = (names: Names, part: Part): string => {
  const equal = SHAPES[part].columns.map(
    column =>
      `BINARY ${loading(part)}.${column} = BINARY ${names.live(part)}.${column}`,
  );
  return `UPDATE ${loading(part)} JOIN ${names.live(part)} ON ${sameKey(names, part)} SET ${loading(part)}.${SAME} = TRUE WHERE ${equal.join(' AND ')}`;
};

// The keys of the live rows that the new data does not have.
const selectGone = (names: Names, part: Part): string => {
  const live = names.live(part);
  const key = SHAPES[part].key.map(column => `${live}.${column}`).join(', ');
  return `SELECT ${key} FROM ${live} LEFT JOIN ${loading(part)} ON ${sameKey(names, part)} WHERE ${loading(part)}.zip IS NULL`;
};

// The columns of a key, in the order of `key`, and their values.
const keySchema = z.record(z.string(), z.string()).readonly();
type Key = z.output<typeof keySchema>;

const upsert = ({ live }: Names, part: Part): string => {
  const { key, columns } = SHAPES[part];
  const set = columns
    .filter(column => !key.includes(column))
    .map(column => `${column} = ${loading(part)}.${column}`);
  return `INSERT INTO ${live(part)} (${columns.join(', ')}) SELECT ${columns.join(', ')} FROM ${loading(part)} FORCE INDEX (${SAME}) WHERE ${SAME} = FALSE ON DUPLICATE KEY UPDATE ${set.join(', ')}`;
};

/** Removes what a load has left. */
export async function clear(
  database: Database,
  parts: readonly Part[],
): Promise<void> {
  for (const part of parts) {
    await database.run(`DROP TABLE IF EXISTS ${loading(part)}`);
  }
}

/** A database, and the names of our tables in it. */
export interface Place {
  readonly database: Database;
  readonly names: Names;
}

async function makeLoadingTable(
  { database, names }: Place,
  part: Part,
): Promise<void> {
  await database.run(`CREATE TABLE ${loading(part)} LIKE ${names.live(part)}`);
  await database.run(
    `ALTER TABLE ${loading(part)} ADD COLUMN ${SAME} boolean NOT NULL DEFAULT FALSE, ADD INDEX ${SAME} (${SAME})`,
  );
  if (SHAPES[part].spatial) {
    await database.run(`ALTER TABLE ${loading(part)} DROP INDEX shape`);
  }
}

const locksOf = (
  { live }: Names,
  parts: readonly Part[],
): readonly string[] => [
  `${YEARS} WRITE`,
  ...parts.flatMap(part => [`${live(part)} WRITE`, `${loading(part)} READ`]),
];

/** What the switch does to one part. */
interface Work {
  readonly part: Part;
  readonly gone: readonly Key[];
}

// Compares the loaded rows with the live ones, while everyone can still read those.
async function compare({ database, names }: Place, part: Part): Promise<Work> {
  await database.run(markSame(names, part));
  const gone = await database.rows(keySchema, selectGone(names, part));
  return { part, gone };
}

async function bringLive(
  { database, names }: Place,
  { part, gone }: Work,
): Promise<void> {
  const same = SHAPES[part].key.map(column => `${column} = ?`).join(' AND ');
  for (const key of gone) {
    await database.run(
      `DELETE FROM ${names.live(part)} WHERE ${same}`,
      Object.values(key),
    );
  }
  await database.run(upsert(names, part));
}

async function publish(place: Place, { year, parts }: Dataset): Promise<void> {
  const { database, names } = place;
  const works: Work[] = [];
  for (const part of parts) {
    works.push(await compare(place, part));
  }
  await database.locked(locksOf(names, parts), async () => {
    for (const work of works) {
      await bringLive(place, work);
      await database.run(`REPLACE INTO ${YEARS} (part, year) VALUES (?, ?)`, [
        names.key(work.part),
        year,
      ]);
    }
  });
  await clear(database, parts);
  for (const part of parts) {
    await database.run(`ANALYZE TABLE ${names.live(part)}`);
  }
}

/** Starts a load. `done` runs once, when the load has ended either way. */
export async function startLoad(
  place: Place,
  dataset: Dataset,
  done: () => Promise<void>,
): Promise<Load> {
  const { database } = place;
  const { parts } = dataset;
  for (const part of parts) {
    await makeLoadingTable(place, part);
  }
  return {
    async write({ part, records }) {
      await database.run(insertRecords(part), [JSON.stringify(records)]);
    },
    async commit() {
      await publish(place, dataset);
      await done();
    },
    async rollback() {
      await clear(database, parts);
      await done();
    },
  };
}
