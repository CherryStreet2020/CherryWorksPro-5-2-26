import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "../../server/db";
import { users } from "@shared/schema";

const SECRET = "do-not-leak@example.com";

async function failure(run: () => Promise<unknown>): Promise<any> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error("expected the query to fail");
}

afterAll(() => pool.end());

describe("database errors reach the app unwrapped", () => {
  it("raw SQL keeps the Postgres code and leaves out the query and its parameters", async () => {
    const err = await failure(() => db.execute(sql`select ${SECRET}::text, 1 / 0`));
    expect(err.code).toBe("22012");
    expect(err.message).toBe("division by zero");
    expect(String(err.stack)).not.toContain(SECRET);
  });

  it("the query builder does too", async () => {
    const err = await failure(() => db.select({ n: sql`1 / 0` }).from(sql`(select 1) t`).execute());
    expect(err.code).toBe("22012");
    expect(err.message).toBe("division by zero");
  });

  it("a duplicate insert inside a transaction still reports 23505 and its constraint", async () => {
    const err = await failure(() =>
      db.transaction(async (tx) => {
        const [row] = await tx.select().from(users).limit(1);
        expect(row).toBeDefined();
        await tx.insert(users).values(row);
      }),
    );
    expect(err.code).toBe("23505");
    expect(err.constraint).toBeTruthy();
    expect(err.message).toMatch(/duplicate key/);
  });
});
