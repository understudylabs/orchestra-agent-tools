import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GATEWAY_URL, LEGACY_GATEWAY_URL, sameGateway } from "../dist/config/defaults.js";

test("new sign-ins default to api.orchestra.ai", () => {
  assert.equal(DEFAULT_GATEWAY_URL, "https://api.orchestra.ai");
});

test("a session saved with the old API host is the same gateway as the new default", () => {
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, DEFAULT_GATEWAY_URL), true);
  assert.equal(sameGateway(DEFAULT_GATEWAY_URL, LEGACY_GATEWAY_URL), true);
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, LEGACY_GATEWAY_URL), true);
  assert.equal(sameGateway(LEGACY_GATEWAY_URL, "http://127.0.0.1:8787"), false);
  assert.equal(sameGateway(DEFAULT_GATEWAY_URL, "https://example.test"), false);
});
