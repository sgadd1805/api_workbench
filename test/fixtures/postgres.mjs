// A Postgres to test against. By default the PGlite engine (Postgres compiled to WebAssembly) behind a real socket,
// so main/db.js talks the wire protocol to it. AW_TEST_PG=postgres://user:pass@host:port/database uses a real server
// instead (a throwaway one: the tests create and drop the schema aw_test).
import net from 'node:net';
import { createRequire } from 'node:module';
const { Client } = createRequire(import.meta.url)('pg');

const SETUP = `
  DROP SCHEMA IF EXISTS aw_test CASCADE; CREATE SCHEMA aw_test;
  CREATE TABLE aw_test.job (id int PRIMARY KEY, status text, note text, at timestamp, amount numeric);
  INSERT INTO aw_test.job VALUES (1,'N','a','2026-12-03 16:30:43.123456',5.00),(2,'N','','2026-12-03 16:30:43',1),(3,'P',NULL,NULL,9007199254740993);
  CREATE TABLE aw_test.flag (name text, env text, value text);
  INSERT INTO aw_test.flag VALUES ('send','A','N'),('send','P','N'),('beta','A','Y'),('beta','P','N');
  CREATE SEQUENCE aw_test.seq;`;

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

export async function startPostgres() {
  let conn, stop = async () => {}, engine = 'pglite';
  if (process.env.AW_TEST_PG) {
    const u = new URL(process.env.AW_TEST_PG);
    conn = { host: u.hostname, port: u.port || '5432', database: u.pathname.slice(1), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
    engine = 'server';
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
    const pg = await PGlite.create(), port = await freePort();
    const server = new PGLiteSocketServer({ db: pg, port, host: '127.0.0.1' });
    await server.start();
    conn = { host: '127.0.0.1', port: String(port), database: 'postgres', user: 'postgres', password: 'pglite-pass' }; // it takes any
    stop = async () => { await server.stop(); await pg.close(); };
  }
  const admin = async (sql) => {
    const c = new Client({ ...conn, port: Number(conn.port), ssl: false });
    await c.connect();
    try { return await c.query(sql); } finally { await c.end(); }
  };
  await admin(SETUP);
  return { engine, admin, stop, connection: { id: 'c1', name: 'testdb', schema: 'aw_test', tls: 'off', passwordCommand: '', caFile: '', ...conn } };
}
