import { test } from "node:test";
import assert from "node:assert/strict";
import { isTransient } from "./transient.ts";

test("slow or unreachable RPC calls are transient", () => {
  assert.ok(isTransient(new Error("The request took too long to respond.")));
  assert.ok(isTransient(new Error("The operation was aborted due to timeout")));
  assert.ok(isTransient(new Error("fetch failed")));
  assert.ok(isTransient(new Error("HTTP request failed. Status: 502")));
  assert.ok(isTransient({ shortMessage: "Bad Gateway" }));
  assert.ok(isTransient({ message: "x", cause: { message: "ECONNRESET" } }));
});

test("real faults are not", () => {
  assert.ok(!isTransient(new Error("execution reverted: NotAllowlisted")));
  assert.ok(!isTransient(new Error("insufficient funds for gas")));
  assert.ok(!isTransient(new TypeError("Cannot read properties of undefined")));
  assert.ok(!isTransient(null));
});
