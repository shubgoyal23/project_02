import pg from "pg";
import { schema } from "./schema.js";

const pool = new pg.Pool({
   connectionString: process.env.DATABASE_URL,
   ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined,
   max: Number(process.env.DATABASE_POOL_SIZE ?? 10),
});

// An idle client erroring (e.g. the server restarted) must not crash the process.
pool.on("error", (err) => console.error("postgres pool error", err));

let healthy = false;

type Queryable = pg.Pool | pg.PoolClient;

const query = async <R extends pg.QueryResultRow>(
   text: string,
   params: unknown[] = [],
   db: Queryable = pool
): Promise<R[]> => {
   const result = await db.query<R>(text, params);
   return result.rows;
};

const withTransaction = async <T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
   const client = await pool.connect();
   try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
   } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
   } finally {
      client.release();
   }
};

const connectPostgres = async (): Promise<void> => {
   await withTransaction(async (client) => {
      // several replicas may start at once; only one applies the schema at a time
      await client.query("SELECT pg_advisory_xact_lock(727274)");
      await client.query(schema);
   });
   healthy = true;
   const { host, pathname } = new URL(process.env.DATABASE_URL ?? "postgres://");
   console.log("postgres connection success:", host, pathname.slice(1));
};

const pingPostgres = async (): Promise<boolean> => {
   if (!healthy) return false;
   try {
      await pool.query("SELECT 1");
      return true;
   } catch {
      return false;
   }
};

export { pool, query, withTransaction, connectPostgres, pingPostgres };
export type { Queryable };
