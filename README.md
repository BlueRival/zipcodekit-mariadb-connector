# @zipcodekit/mariadb

<img src="https://bluerival.com/oss/zipcodekit/_assets/_mascot/icon_center_300.png" alt="The zipcodekit homing pigeon" width="180" align="right">

[![Release](https://github.com/BlueRival/zipcodekit-mariadb-connector/actions/workflows/release.yml/badge.svg)](https://github.com/BlueRival/zipcodekit-mariadb-connector/actions/workflows/release.yml)
[![codecov](https://codecov.io/gh/BlueRival/zipcodekit-mariadb-connector/branch/main/graph/badge.svg)](https://codecov.io/gh/BlueRival/zipcodekit-mariadb-connector)
[![Quality Gate Status](https://sonarqube.us/api/project_badges/measure?project=BlueRival_zipcodekit-mariadb-connector&metric=alert_status)](https://sonarqube.us/summary/new_code?id=BlueRival_zipcodekit-mariadb-connector)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/BlueRival/zipcodekit-mariadb-connector/badge)](https://scorecard.dev/viewer/?uri=github.com/BlueRival/zipcodekit-mariadb-connector)
[![Socket Badge](https://badge.socket.dev/npm/package/@zipcodekit/mariadb)](https://badge.socket.dev/npm/package/@zipcodekit/mariadb)

**Zipcode Kit loads US ZIP codes into MariaDB and keeps the old data live until the new data is ready.**

[Documentation](https://bluerival.com/oss/zipcodekit/mariadb) &middot; [Change log](https://github.com/BlueRival/zipcodekit-mariadb-connector/blob/main/CHANGELOG.md)

With the MariaDB connector for [Zipcode Kit](https://github.com/BlueRival/zipcodekit), your app can look up ZIP codes
in the database you already use. You need MariaDB 10.11 or newer.
We test the connector on MariaDB 10.11, 11.4, 11.8 and 12.3.

If you're new to ZIP codes, read [how US ZIP codes work](https://bluerival.com/oss/zipcodekit/zip-codes).

If you use MySQL, install [@zipcodekit/mysql](https://github.com/BlueRival/zipcodekit-mysql-connector).

- **Locations.** You get the longitude and latitude of each ZIP code.
- **Counties.** You get every county each ZIP code covers.
- **Boundaries.** You can load the shapes of the ZIP code areas to find which one contains a point.
- **Updates.** Your views and foreign keys keep working after each load.

<br clear="right">

## Install

```sh
npm install zipcodekit @zipcodekit/mariadb
```

Zipcode Kit needs Node.js 22 or newer.

The `@zipcodekit/mariadb` package comes with the `mysql2` driver. The connector has no command of its own.
The `zipcodekit` command loads it when you use `--to mariadb`.

The first two numbers of the connector's version must match those of `zipcodekit`. For example, use
`@zipcodekit/mariadb` `0.2.x` with `zipcodekit` `0.2.x`.

## Quick start

```sh
ZIPCODEKIT_URL='mysql://user:password@localhost:3306/mydatabase?ssl={}' npx zipcodekit load --to mariadb
# You now have the location of each ZIP code and the states and counties it covers.
```

Use the address of your MariaDB database for `ZIPCODEKIT_URL`. The address starts with `mysql://` because
the connector uses the `mysql2` driver. The driver works with MariaDB too.

With `?ssl={}` at the end of the address, the driver encrypts the connection. It also checks the server's
certificate. The server must offer encryption with a certificate your computer trusts.

If you run MariaDB on your own computer without such a certificate, leave out `?ssl={}`.

By default, Zipcode Kit loads `points`, `states` and `counties`. You can run the first three queries below
with those parts.

To find which ZIP code contains a point, add `--include points,states,counties,boundaries` to the load command.
The boundaries are a 326 MB download.

To see the table changes before you load the data, set `ZIPCODEKIT_URL` and run `npx zipcodekit plan --to mariadb`.
The `plan` command prints what `load` would run to make or update the tables. It changes nothing.

## Tables

By default, Zipcode Kit uses the database named in `ZIPCODEKIT_URL`. The default table names start with `zipcodekit_`.
Land and water areas are in square meters.

In each pair of coordinates, longitude comes first, then latitude.
MariaDB stores them without a coordinate system (SRID 0).

| Table                   | One row for                      | Columns                                                                  |
| ----------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| `zipcodekit_points`     | each ZIP                         | `zip`, `lon`, `lat`, `land_m2`, `water_m2`, `point`                      |
| `zipcodekit_states`     | each ZIP in each of its states   | `zip`, `state` (`CO`), `fips` (`08`), `name`, `land_m2`, `water_m2`      |
| `zipcodekit_counties`   | each ZIP in each of its counties | `zip`, `county` (`08059`), `name`, `state` (`CO`), `land_m2`, `water_m2` |
| `zipcodekit_boundaries` | each ZIP                         | `zip`, `boundary`                                                        |
| `zipcodekit_years`      | each table above                 | `part`, `year`: the year of its data                                     |

Your app can still search the old data while Zipcode Kit loads the new data into separate tables
and compares the new rows with the old ones.

Then Zipcode Kit locks the tables for the parts you loaded, writes only the rows that changed
and unlocks the tables. How long a search waits depends on how much changed.

A search that starts while the tables are locked waits until they unlock, then gets the new data.
No search gets a mix of old and new data.

We measured the longest wait for a search on a laptop with MariaDB 12.3 and the 2026 data.

- When nothing changed, the longest wait was less than 0.01 seconds, with or without all boundaries.
- When every row in the default parts (points, states, counties) changed, the longest wait was 0.5 seconds.
- When we loaded all boundaries and every boundary changed, the longest wait was 7.5 seconds.

If another program's transaction holds a lock on one of the tables for more than 10 seconds, Zipcode Kit
stops the load. Your app keeps using the old data. Searches can also wait those 10 seconds.

The tables stay in place, so your views and foreign keys keep working.

Zipcode Kit refuses a second load while one is running.

## Choose where the data goes

Both `load` and `plan` let you choose the database and table names. Use `--database` to override the
database name in `ZIPCODEKIT_URL`. The database must already exist.

Use `--tables` to name the tables. For example, in your `maps` database, you can put the coordinates
in `zip_points` and the states in `zip_states`.

```sh
export ZIPCODEKIT_URL='mysql://user:password@localhost:3306/mydatabase?ssl={}'
npx zipcodekit load --to mariadb --database maps \
  --tables points=zip_points,states=zip_states
```

Each part you leave out of `--tables` keeps its default name. Here, the counties go into `zipcodekit_counties`.

Separate the `part=name` pairs with commas. If you use `--include`, every part you name in `--tables`
must also appear in `--include`.

Database and table names can contain letters, digits, underscores and hyphens. Start each name with a
letter or an underscore. Table names you choose can have up to 48 characters and can't start with `zipcodekit`.

Zipcode Kit records the year of each part in `zipcodekit_years`. It removes the temporary tables it fills
during a load.

If a table already exists and Zipcode Kit didn't create it for that part, the command stops and leaves
the table alone.

Use the same options for each update. If you choose new names, Zipcode Kit creates new tables in the
same database. It leaves the old tables alone.

## Queries

The queries below use the default names. Run them in the database you chose, using your table names.
For example, replace `zipcodekit_points` with `zip_points`.

Put backticks around any name that contains a hyphen, as in `` `zip-points` ``.

We run all four queries against a real MariaDB server in the connector's tests.

The names that start with a colon stand for values you supply. With the `mysql2` driver, set
`namedPlaceholders: true` when you open the connection.

### Look up a ZIP code

```sql
SELECT lon, lat FROM zipcodekit_points WHERE zip = :zip
```

### List every ZIP code in a state

Use the two letters of the state, such as `CO`, for `:state`.

```sql
SELECT zip FROM zipcodekit_states WHERE state = :state ORDER BY zip
```

### Find ZIP codes near a point, nearest first

Give MariaDB the longitude, latitude and distance in meters. The first condition selects points in a box
around the search circle. The second keeps only the ZIP codes whose points fall within the distance you gave.

`FORCE INDEX (shape)` tells MariaDB to use the `shape` index. Without it, MariaDB reads the whole table
for this query and takes longer to give you the same answer.

```sql
SELECT zip
FROM zipcodekit_points FORCE INDEX (shape)
WHERE MBRContains(
    LineString(
      POINT(:lon - :meters / (110000 * COS(RADIANS(:lat))), :lat - :meters / 110000),
      POINT(:lon + :meters / (110000 * COS(RADIANS(:lat))), :lat + :meters / 110000)
    ),
    point
  )
  AND ST_Distance_Sphere(point, POINT(:lon, :lat)) <= :meters
ORDER BY ST_Distance_Sphere(point, POINT(:lon, :lat))
```

### Find the ZIP code that contains a point

You need the boundaries for this query.

```sql
SELECT zip
FROM zipcodekit_boundaries
WHERE ST_Intersects(boundary, POINT(:lon, :lat))
```

MariaDB draws a straight line on a flat map between each pair of neighboring corners of a ZIP code area.
The MongoDB and MySQL connectors follow the curve of the earth. For a point right next to a boundary,
the connectors can give different answers.

## Versions and Support

| Version | Branch | What to expect                                      |
| ------- | ------ | --------------------------------------------------- |
| `0.x`   | `main` | A minor release may change how you use Zipcode Kit. |

## Contribute

[CONTRIBUTING.md](https://github.com/BlueRival/zipcodekit-mariadb-connector/blob/main/CONTRIBUTING.md)
covers how to build and test the MariaDB connector, how to open a pull request, who may merge it and how we
release a change.

## Security

Report a vulnerability privately as described in
[SECURITY.md](https://github.com/BlueRival/zipcodekit-mariadb-connector/blob/main/SECURITY.md).

## License

MIT. See [LICENSE](https://github.com/BlueRival/zipcodekit-mariadb-connector/blob/main/LICENSE).
