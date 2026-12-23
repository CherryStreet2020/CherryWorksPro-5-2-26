import { DrizzleQueryError } from "drizzle-orm/errors";
import { PgPreparedQuery } from "drizzle-orm/pg-core";

/**
 * Since 0.44 drizzle wraps every failed query in a DrizzleQueryError: the
 * Postgres error (with `code`, `constraint`, `detail`) moves to `.cause`, and
 * `.message` becomes the full SQL text plus its parameters.
 *
 * This app checks `err.code === "23505"` and similar in dozens of places, and
 * many routes return `err.message` to the browser. Left wrapped, duplicate
 * checks would stop matching and customer data in query parameters could end
 * up in responses and logs. So put back the original error at the one point
 * where drizzle wraps it.
 *
 * Imported by server/db.ts for its side effect. Throws at startup if a future
 * drizzle version renames the method, rather than letting wrapped errors through.
 */
const PATCHED = Symbol.for("cwpro.drizzleRawErrors");
const proto = PgPreparedQuery.prototype as any;

if (!proto[PATCHED]) {
  const original = proto.queryWithCache;
  if (typeof original !== "function") {
    throw new Error("drizzle-raw-errors: PgPreparedQuery.queryWithCache not found; check the drizzle-orm version");
  }
  proto.queryWithCache = async function (this: unknown, ...args: unknown[]) {
    try {
      return await original.apply(this, args);
    } catch (err) {
      throw err instanceof DrizzleQueryError && err.cause ? err.cause : err;
    }
  };
  proto[PATCHED] = true;
}
