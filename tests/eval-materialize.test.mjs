import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { allowedCaptureUrl, portableCaptureFileName } from "../dist/evals/materialize.js";

describe("eval capture download origins", () => {
  it("accepts R2 and same-origin loopback URLs and refuses everything else", () => {
    const r2 = "https://bucket-1.r2.cloudflarestorage.com/captures/req_1.jsonl?sig=x";
    assert.equal(allowedCaptureUrl(r2, "https://gateway.example.test"), r2);
    assert.equal(
      allowedCaptureUrl("http://localhost:8787/captures/0", "http://localhost:8787"),
      "http://localhost:8787/captures/0",
    );
    assert.throws(
      () => allowedCaptureUrl("http://169.254.169.254/latest/meta-data", "http://localhost:8787"),
      /untrusted origin/,
    );
    assert.throws(
      () => allowedCaptureUrl("http://localhost:9999/captures/0", "http://localhost:8787"),
      /untrusted origin/,
    );
    assert.throws(
      () => allowedCaptureUrl("https://gateway.example.test/captures/0", "https://gateway.example.test"),
      /untrusted origin/,
    );
    assert.throws(
      () => allowedCaptureUrl("https://user:pass@bucket-1.r2.cloudflarestorage.com/x", "https://gateway.example.test"),
      /must not contain credentials/,
    );
  });
});

describe("eval capture filenames", () => {
  it("bounds long request IDs and avoids Windows device basenames", () => {
    const ascii = portableCaptureFileName("a".repeat(400));
    const unicode = portableCaptureFileName(`${"a".repeat(400)}${"界".repeat(200)}`);
    const suffixed = portableCaptureFileName("a".repeat(400), "-0123456789ab");

    assert.equal(portableCaptureFileName("a".repeat(400)), ascii, "portable filenames must be deterministic");
    for (const name of [ascii, unicode, suffixed]) {
      assert.ok(Buffer.byteLength(name) <= 240, `${name.length} bytes exceeds the limit`);
      assert.match(name, /^[a-zA-Z0-9._-]+\.jsonl$/);
    }
    assert.match(suffixed, /-0123456789ab\.jsonl$/);
    assert.equal(portableCaptureFileName("CON"), "_CON.jsonl");
    assert.equal(portableCaptureFileName("lpt1.txt"), "_lpt1.txt.jsonl");
    assert.equal(portableCaptureFileName(".."), "request.jsonl");
  });
});
