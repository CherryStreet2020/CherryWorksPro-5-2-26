import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { patchSchema } from "@shared/patch-schema";
import { insertMarketingCampaignSchema, insertMarketingSequenceSchema } from "@shared/schema";

describe("patchSchema", () => {
  it("leaves out every field the caller left out, even those with defaults", () => {
    expect(patchSchema(insertMarketingCampaignSchema).parse({ name: "Renamed" })).toEqual({ name: "Renamed" });
    expect(patchSchema(insertMarketingSequenceSchema).parse({ name: "Renamed" })).toEqual({ name: "Renamed" });
  });

  it("finds defaults under optional and nullable, and keeps the other rules", () => {
    const schema = patchSchema(
      z.object({
        a: z.string().max(3).default("x").optional(),
        b: z.string().default("x").nullable(),
        c: z.number().optional().default(1),
      }),
    );
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ a: "ok", b: null, c: 2 })).toEqual({ a: "ok", b: null, c: 2 });
    expect(schema.safeParse({ a: "too long" }).success).toBe(false);
  });

  it("is used instead of .partial() everywhere", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else if (/\.tsx?$/.test(name) && name !== "patch-schema.ts") {
          const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
          if (/\.partial\(/.test(code)) offenders.push(file);
        }
      }
    };
    ["server", "shared", "client/src"].forEach(walk);
    expect(offenders).toEqual([]);
  });
});

describe("validation messages", () => {
  it("says Required for a missing field, and keeps a field's own message", () => {
    const schema = z.object({ a: z.string(), b: z.string({ error: "Pick a client" }) });
    expect(schema.safeParse({}).error?.issues.map((i) => i.message)).toEqual(["Required", "Pick a client"]);
  });
});
