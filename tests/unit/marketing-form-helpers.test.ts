import { describe, it, expect } from "vitest";
import { editedFields } from "../../client/src/lib/form-refresh";
import { batches, without } from "../../client/src/lib/batches";

describe("editedFields", () => {
  it("lists only what the user changed since the last server values", () => {
    const baseline = { firstName: "Ann", phone: "", notes: "x" };
    expect(editedFields(baseline, { ...baseline })).toEqual([]);
    expect(editedFields(baseline, { ...baseline, phone: "555", notes: "" })).toEqual(["phone", "notes"]);
  });
});

describe("batches", () => {
  it("covers every item once, in order, within the cap", () => {
    const ids = Array.from({ length: 450 }, (_, i) => i);
    const out = batches(ids, 200);
    expect(out.map((b) => b.length)).toEqual([200, 200, 50]);
    expect(out.flat()).toEqual(ids);
  });
  it("sends nothing for an empty list and rejects a bad size", () => {
    expect(batches([], 200)).toEqual([]);
    expect(() => batches([1], 0)).toThrow();
  });
});

describe("without", () => {
  it("takes finished ids off the current selection and adds none back", () => {
    const selected = new Set(["a", "b", "c"]);
    expect(Array.from(without(selected, ["a", "c"]))).toEqual(["b"]);
    expect(selected.size).toBe(3);
    // Selection cleared by a brand or filter change while the batch was running.
    expect(without(new Set<string>(), ["a"]).size).toBe(0);
  });
});
