// The connection, and what its failures mean.

import { type Connection, createConnection } from 'mysql2/promise';
import { z } from 'zod';
import { ConnectorError, type ConnectorErrorCode } from 'zipcodekit';

type Value = string | number;

/** A connection that runs one statement after the other. */
export interface Database {
  /** Runs a statement, and gives its rows as the schema types them. */
  rows<Row extends z.ZodType>(
    row: Row,
    sql: string,
    values?: readonly Value[],
  ): Promise<readonly z.output<Row>[]>;
  run(sql: string, values?: readonly Value[]): Promise<void>;
  /**
   * Runs the work in one transaction while nobody else reads or writes these tables: all of
   * it counts, or nothing. Each lock is `table WRITE` or `table READ`.
   */
  locked(locks: readonly string[], work: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}

// How long a load waits for the tables. Every search waits behind it for as long.
const SECONDS = '10';

const UNREACHABLE = [
  'unreachable',
  'No MariaDB server answers at the address in ZIPCODEKIT_URL.',
] as const;
const DENIED = [
  'denied',
  'MariaDB refuses the user, the password or the database. Look at ZIPCODEKIT_URL and --database.',
] as const;
export const NO_DATABASE = [
  'denied',
  'The address in ZIPCODEKIT_URL names no database. Name it with --database, or in the address: mysql://user:password@host/database.',
] as const;
const NOT_ALLOWED = [
  'denied',
  'The user of the database may not do this. Ask its owner for the right, or have them run what "zipcodekit plan" prints, and then load with --data-only.',
] as const;
const NOT_SUPPORTED = [
  'not_supported',
  'The server does not know a statement of this connector. It needs MariaDB 10.11 or newer.',
] as const;

const MEANINGS: Readonly<
  Record<string, readonly [ConnectorErrorCode, string]>
> = {
  ECONNREFUSED: UNREACHABLE,
  ENOTFOUND: UNREACHABLE,
  ETIMEDOUT: UNREACHABLE,
  EHOSTUNREACH: UNREACHABLE,
  ER_ACCESS_DENIED_ERROR: DENIED,
  ER_BAD_DB_ERROR: DENIED,
  ER_DBACCESS_DENIED_ERROR: DENIED,
  ER_NO_DB_ERROR: NO_DATABASE,
  HANDSHAKE_NO_SSL_SUPPORT: [
    'unreachable',
    'The MariaDB server offers no encrypted connection, and the address in ZIPCODEKIT_URL asks for one with ssl.',
  ],
  HANDSHAKE_SSL_ERROR: [
    'unreachable',
    'The certificate of the MariaDB server is not one that this computer trusts. NODE_EXTRA_CA_CERTS can name the file of its certificate authority.',
  ],
  ER_TABLEACCESS_DENIED_ERROR: NOT_ALLOWED,
  ER_SPECIFIC_ACCESS_DENIED_ERROR: NOT_ALLOWED,
  ER_PARSE_ERROR: NOT_SUPPORTED,
  ER_SP_DOES_NOT_EXIST: NOT_SUPPORTED,
  ER_LOCK_WAIT_TIMEOUT: [
    'in_use',
    `A transaction of another program held the tables for ${SECONDS} seconds. The old data is still live. End that transaction, and load again.`,
  ],
  ER_TABLE_EXISTS_ERROR: [
    'name_taken',
    'A table that this load needs is there already, and this tool did not make it for this part. Rename it, or choose another name with --tables.',
  ],
  ER_ROW_IS_REFERENCED_2: [
    'in_use',
    'A foreign key of yours points at a ZIP that is not in the new data. Change or remove those rows, or give the foreign key ON DELETE SET NULL or CASCADE.',
  ],
};

const codeSchema = z.object({ code: z.string() });

// The same failure, in the words of the interface when it is an expected one.
function explain(error: Error): Error {
  const { data } = codeSchema.safeParse(error);
  const meaning = MEANINGS[data?.code ?? ''];
  return meaning === undefined ? error : new ConnectorError(...meaning, error);
}

async function connectTo(url: string, name?: string): Promise<Connection> {
  // The name goes before the one in the address.
  const options = name === undefined ? {} : { database: name };
  const connection = await createConnection({ uri: url, ...options }).catch(
    (caught: Error) => {
      throw explain(caught);
    },
  );
  // A connection that breaks between two statements. The next statement fails with it.
  connection.on('error', () => {});
  return connection;
}

type Query = (
  sql: string,
  values?: readonly Value[],
) => Promise<z.output<typeof resultSchema>>;

// Rows, or the summary of a statement that gives none.
const resultSchema = z.union([z.array(z.looseObject({})), z.looseObject({})]);

// START TRANSACTION would give the tables back, so the transaction starts with autocommit off.
async function whileLocked(
  query: Query,
  locks: readonly string[],
  work: () => Promise<void>,
): Promise<void> {
  await query(`SET autocommit = 0, lock_wait_timeout = ${SECONDS}`);
  try {
    await query(`LOCK TABLES ${locks.join(', ')}`);
    await work();
    await query('COMMIT');
  } catch (caught) {
    await query('ROLLBACK');
    throw caught;
  } finally {
    await query('UNLOCK TABLES');
    await query('SET autocommit = 1');
  }
}

/** Connects to the database at the address, or to the one with this name there. */
export async function openDatabase(
  url: string,
  name?: string,
): Promise<Database> {
  const connection = await connectTo(url, name);
  const query: Query = async (sql, values = []) => {
    const [result] = await connection
      .query(sql, [...values])
      .catch((caught: Error) => {
        throw explain(caught);
      });
    return resultSchema.parse(result);
  };
  return {
    async rows(row, sql, values) {
      return z.array(row).parse(await query(sql, values));
    },
    async run(sql, values) {
      await query(sql, values);
    },
    async locked(locks, work) {
      await whileLocked(query, locks, work);
    },
    async close() {
      await connection.end();
    },
  };
}
