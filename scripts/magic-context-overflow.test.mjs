import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

// Resolve the named import used by the installed entry point; bundle hashes change on upgrade.
const entry = new URL("../vendor/node_modules/@cortexkit/pi-magic-context/dist/index.js", import.meta.url);
const overflowImports = [...readFileSync(entry, "utf8").matchAll(
  /import\s*\{([^}]+)\}\s*from\s*["'](\.\/[^"']+)["']/g,
)].filter((match) => /(?:^|,)\s*detectOverflow\s*(?:,|$)/.test(match[1]));
assert.equal(overflowImports.length, 1, "Installed entry must import detectOverflow from exactly one chunk");
const { detectOverflow } = await import(new URL(overflowImports[0][2], entry));

const message = "api basic: Context window is full. Reduce conversation history, system prompt, or tools. (request id: 202610301124087838091348268d9d6xcCGpiTd)";

test("recognizes the provider error without treating the request ID as a limit", () => {
  for (const error of [
    message,
    `400: ${JSON.stringify({ code: null, message, param: null, type: "invalid_request_error" })}`,
    new Error(message),
    { message },
    { error: { message } },
    "CONTEXT WINDOW IS FULL",
  ]) {
    const result = detectOverflow(error);
    assert.equal(result.isOverflow, true);
    assert.equal(result.reportedLimit, undefined);
    assert.equal(result.reportedInputTokens, undefined);
  }
});

test("preserves existing overflow recognition and limit extraction", () => {
  assert.equal(detectOverflow("prompt is too long").isOverflow, true);
  const result = detectOverflow("maximum context length is 200000 tokens");
  assert.equal(result.isOverflow, true);
  assert.equal(result.reportedLimit, 200000);
});

test("does not classify unrelated provider failures as context overflow", () => {
  for (const error of [
    "429: rate limit exceeded",
    "401: invalid API key",
    "500: internal server error",
    "Context window is available",
    "",
    null,
  ]) {
    assert.equal(detectOverflow(error).isOverflow, false);
  }
});
