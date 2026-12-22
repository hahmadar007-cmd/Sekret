import test from "node:test";
import assert from "node:assert/strict";
import { search, format, number, validName } from "./phone.js";
import { readFileSync } from "node:fs";
test("search by country or calling code", () => {
  assert.equal(search("Pakistan")[0].id, "PK");
  assert(search("+1").some((c) => c.id === "CA"));
});
test("national input to E.164", () => {
  assert.equal(number(format("03001234567", "PK"), "PK"), "+923001234567");
  assert.equal(number("123", "PK"), null);
  assert.equal(number("2025550142", "US"), "+12025550142");
});
test("match daemon username constraints", () => {
  assert(validName("Qasim_1"));
  for (const s of ["", "a b", "a".repeat(33), "@user"]) assert(!validName(s));
});
test("manifest icon dimensions", () => {
  for (const icon of JSON.parse(readFileSync("public/manifest.webmanifest"))
    .icons) {
    const png = readFileSync("public" + icon.src);
    assert.equal(icon.sizes, png.readUInt32BE(16) + "x" + png.readUInt32BE(20));
  }
});
