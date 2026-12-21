import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GATEWAY_URL, LEGACY_GATEWAY_URL, sameGateway } from "../dist/config/defaults.js";
import { buildInstrumentCheckReport } from "../dist/commands/instrument.js";

test("new sign-ins default to api.orchestra.ai", () => {
  assert.equal(DEFAULT_GATEWAY_URL, "https://api.orchestra.ai");
});

test("a session saved with the old API host is the same gateway as the new default", () => {
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, DEFAULT_GATEWAY_URL), true);
  assert.equal(sameGateway(DEFAULT_GATEWAY_URL, LEGACY_GATEWAY_URL), true);
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, LEGACY_GATEWAY_URL), true);
  assert.equal(sameGateway(`${LEGACY_GATEWAY_URL}/`, DEFAULT_GATEWAY_URL), true);
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, "http://127.0.0.1:8787"), false);
  assert.equal(sameGateway(DEFAULT_GATEWAY_URL, "https://example.test"), false);
});

test("instrument --check counts an SDK pointed at the old API host as wired", () => {
  for (const value of ["https://api.understudylabs.com", "https://api.orchestra.ai/v1"]) {
    const report = buildInstrumentCheckReport({ env: { ANTHROPIC_BASE_URL: value }, source: "/nonexistent" });
    assert.equal(report.ok, true, value);
  }
  const elsewhere = buildInstrumentCheckReport({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, source: "/nonexistent" });
  assert.equal(elsewhere.ok, false);
});
