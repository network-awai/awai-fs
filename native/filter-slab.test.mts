import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FilterSlab, HierarchicalFilter, filterMayContain, filterByteLenForSize } from "./filter-slab.mts";

describe("AWAI-4595 M3 FilterSlab", () => {
  it("never rules out a true gram match", () => {
    const slab = new FilterSlab();
    const content = Buffer.from("hello layered world hello");
    const r = slab.intern(content);
    assert.equal(filterMayContain(r.filter, Buffer.from("hello")), true);
    assert.equal(filterMayContain(r.filter, Buffer.from("wor")), true);
    assert.equal(filterMayContain(r.filter, Buffer.from("xy")), true);
  });

  it("deduplicates identical filters by SHA-256 key", () => {
    const slab = new FilterSlab();
    const a = slab.intern(Buffer.from("duplicate-content-123"));
    const b = slab.intern(Buffer.from("duplicate-content-123"));
    assert.equal(a.key, b.key);
    assert.equal(b.dedupHit, true);
    assert.equal(slab.stats().uniqueFilters, 1);
  });

  it("sizes filters by content size", () => {
    assert.equal(filterByteLenForSize(0), 0);
    assert.equal(filterByteLenForSize(2000000), 0);
    assert.equal(filterByteLenForSize(100), 64);
    assert.equal(filterByteLenForSize(1000), 256);
  });

  it("hierarchical overlay replaces copy-up and hides whiteouts", () => {
    const hf = new HierarchicalFilter();
    hf.setShared("a.txt", Buffer.from("base-alpha-content"));
    hf.setShared("b.txt", Buffer.from("base-beta-content"));
    hf.setShared("c.txt", Buffer.from("base-gamma-content"));
    hf.setDelta("a.txt", Buffer.from("delta-alpha-replacement"));
    hf.setDelta("b.txt", null);
    hf.setDelta("new.txt", Buffer.from("brand-new-delta-content"));
    const store = new Map([
      ["a.txt", Buffer.from("delta-alpha-replacement")],
      ["b.txt", Buffer.from("base-beta-content")],
      ["c.txt", Buffer.from("base-gamma-content")],
      ["new.txt", Buffer.from("brand-new-delta-content")],
    ]);
    const read = (p: string) => store.get(p) ?? null;
    assert.deepEqual(hf.search(Buffer.from("base-alpha"), read), []);
    assert.deepEqual(hf.search(Buffer.from("delta-alpha"), read), ["a.txt"]);
    assert.deepEqual(hf.search(Buffer.from("base-beta"), read), []);
    assert.deepEqual(hf.search(Buffer.from("base-gamma"), read), ["c.txt"]);
    assert.deepEqual(hf.search(Buffer.from("brand-new"), read), ["new.txt"]);
    const st = hf.stats();
    assert.equal(st.sharedEntries, 3);
    assert.equal(st.deltaEntries, 2);
    assert.equal(st.whiteouts, 1);
    assert.equal(st.effectiveEntries, 3);
  });
});
