import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { clients, orgs, projectMembers, projects, users } from "@shared/schema";
import { db } from "../../server/db";
import { storage } from "../../server/storage";

const RUN = `rates-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let orgId: string;
let projectId: string;
let userId: string;

beforeAll(async () => {
  [{ id: orgId }] = await db.insert(orgs).values({ name: RUN, slug: RUN }).returning();
  [{ id: userId }] = await db
    .insert(users)
    .values({ orgId, email: `${RUN}@example.test`, password: "x", name: RUN, role: "TEAM_MEMBER" })
    .returning();
  const [client] = await db.insert(clients).values({ orgId, name: RUN }).returning();
  [{ id: projectId }] = await db.insert(projects).values({ orgId, clientId: client.id, name: RUN }).returning();
});

afterAll(async () => {
  await db.delete(projectMembers).where(eq(projectMembers.orgId, orgId));
  await db.delete(projects).where(eq(projects.orgId, orgId));
  await db.delete(clients).where(eq(clients.orgId, orgId));
  await db.delete(users).where(eq(users.orgId, orgId));
  await db.delete(orgs).where(eq(orgs.id, orgId));
});

async function add(hourlyRate: string, costRateHourly: string, costRateIsDefault = false) {
  const m = await storage.addProjectMember({ orgId, projectId, userId, hourlyRate, costRateHourly }, { costRateIsDefault });
  return [m.hourlyRate, m.costRateHourly];
}

describe("adding someone to a project they are already on", () => {
  it("uses the rates given now, lower ones included, and keeps the ones not given", async () => {
    expect(await add("150.00", "90.00")).toEqual(["150.00", "90.00"]);
    expect(await add("120.00", "70.00")).toEqual(["120.00", "70.00"]);
    // No cost rate given: the person's default (95) must not replace 70.
    expect(await add("130.00", "95.00", true)).toEqual(["130.00", "70.00"]);
    // No bill rate given.
    expect(await add("0", "60.00")).toEqual(["130.00", "60.00"]);
    // No cost rate set yet: the default fills it in.
    expect(await add("130.00", "0")).toEqual(["130.00", "0.00"]);
    expect(await add("130.00", "95.00", true)).toEqual(["130.00", "95.00"]);
    const rows = await db.select().from(projectMembers).where(eq(projectMembers.projectId, projectId));
    expect(rows).toHaveLength(1);
  });
});
