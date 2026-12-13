import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contract, definitions, validate } from "../lib/conv/schema.mjs";
import { requests as opsRequests } from "../lib/ops/schema.mjs";
import { errorCodes } from "../lib/ops/contract.mjs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const fixtures = JSON.parse(read("../contracts/conv-fixtures.json"));

test("generated conversational contract matches the executable source", () => {
  assert.equal(read("../contracts/conv-api.schema.json"), JSON.stringify(contract, null, 2) + "\n");
  assert.equal(contract.version, "conv-api-1");
  assert.equal(contract.$id, "conv-api-1");
  assert.deepEqual(definitions["confirmation-request"], opsRequests.confirm);
  assert.deepEqual(definitions.actionId.enum, ["nav.open_workspace", "att.my_schedule", "att.department_schedule",
    "att.schedule_history", "att.publish_schedule_change"]);
  assert.deepEqual([...definitions.errorBody.properties.code.enum].sort(), Object.keys(errorCodes).sort());
  const refs = [];
  const walk = value => {
    if (!value || typeof value !== "object") return;
    if (value.$ref) refs.push(value.$ref);
    for (const child of Object.values(value)) walk(child);
  };
  walk(definitions);
  for (const ref of refs) assert.ok(definitions[ref.split("/").at(-1)], ref);
});

test("fixture inventory has unique names and clear expectations", () => {
  assert.equal(fixtures.version, "conv-api-1");
  assert.equal(new Set(fixtures.fixtures.map(f => f.name)).size, fixtures.fixtures.length);
  assert.ok(fixtures.fixtures.filter(f => f.valid).length >= 20);
  assert.ok(fixtures.fixtures.filter(f => !f.valid).length >= 20);
  for (const fixture of fixtures.fixtures) {
    assert.ok(definitions[fixture.schema], fixture.name);
    assert.ok(["request", "response"].includes(fixture.category), fixture.name);
    assert.equal(typeof fixture.valid, "boolean", fixture.name);
    if (!fixture.valid) assert.ok(fixture.expectedError, fixture.name);
  }
  assert.doesNotMatch(JSON.stringify(fixtures), /visitor|gate pass|arrival|departure|guard/i);
  assert.doesNotMatch(JSON.stringify(fixtures), /@(?!(?:example\.test)\b)[a-z0-9.-]+\.[a-z]{2,}/i);
});

for (const fixture of fixtures.fixtures) test("fixture " + fixture.name, () => {
  const errors = validate(fixture.schema, fixture.body);
  if (fixture.valid) assert.deepEqual(errors, [], fixture.name);
  else assert.ok(errors.some(error => error.includes(fixture.expectedError)), `${fixture.name}: ${errors.join("; ")}`);
});
