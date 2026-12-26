// Starts MariaDB in a container for the tests, and removes it afterwards.
// ZIPCODEKIT_TEST_URL names a server that is already running: its data is deleted.

import { execFileSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { createConnection } from 'mysql2/promise';

// ZIPCODEKIT_TEST_IMAGE names another version to test.
const IMAGE = process.env['ZIPCODEKIT_TEST_IMAGE'] ?? 'mariadb:12.3';
const PASSWORD = 'zipcodekit';
const TRIES = 120;

const docker = (...args: readonly string[]): string =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();

async function answers(url: string): Promise<boolean> {
  try {
    const connection = await createConnection({ uri: url });
    await connection.end();
    return true;
  } catch {
    return false;
  }
}

async function waitFor(url: string): Promise<void> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    if (await answers(url)) {
      return;
    }
    await setTimeout(500);
  }
  throw new Error('The database of the tests does not answer.');
}

export default async function setup(): Promise<() => void> {
  if (process.env['ZIPCODEKIT_TEST_URL'] !== undefined) {
    return () => {};
  }
  const id = docker(
    'run',
    '--detach',
    '--rm',
    `--env=MARIADB_ROOT_PASSWORD=${PASSWORD}`,
    '--env=MARIADB_DATABASE=zips',
    '--publish=127.0.0.1::3306',
    IMAGE,
  );
  const url = `mysql://root:${PASSWORD}@${docker('port', id, '3306')}/zips`;
  await waitFor(url);
  process.env['ZIPCODEKIT_TEST_URL'] = url;
  return () => {
    docker('stop', id);
  };
}
