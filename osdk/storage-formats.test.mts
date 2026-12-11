import assert from "node:assert/strict";
import test from "node:test";
import { load, readDoc, readSource, render } from "./storage-formats.mts";
import { $Objects } from "./sdk/dist/index.js";

test("the comparison is of the ontology's objects, and the document is made from it", () => {
  const { formats, features } = load(readSource());
  assert.equal($Objects.StorageFormat.apiName, "StorageFormat");
  assert.equal($Objects.FormatFeature.apiName, "FormatFeature");
  assert.equal(new Set(features.map((f) => f.featureId)).size, features.length);
  assert.equal(render({ formats, features }), readDoc());
});

test("a gap or a made-up value is refused", () => {
  const edit = (change: (s: any) => void) => () => { const s = structuredClone(readSource()); change(s); load(s); };
  assert.throws(edit((s) => { delete s.formats[0].features.encryption; }), /FORMAT_FEATURES_INCOMPLETE/);
  assert.throws(edit((s) => { s.formats[0].features.encryption.state = "maybe"; }), /FORMAT_BAD_STATE/);
  assert.throws(edit((s) => { s.formats[0].features.save.state = "unknown"; }), /FORMAT_UNKNOWN_HAS_NO_VALUE/);
  assert.throws(edit((s) => { s.formats[0].features.save.detail = ""; }), /FORMAT_VALUE_MISSING/);
  assert.throws(edit((s) => { s.formats = s.formats.slice(0, 7); }), /FORMAT_TOO_FEW: filesystem/);
  assert.throws(edit((s) => { s.formats.push(s.formats[0]); }), /FORMAT_DUPLICATE/);
});
