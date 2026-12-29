import assert from "node:assert/strict";
import { chatCompletion } from "./llm.js";

const keys = [
  "LLM_BASE_URL",
  "LLM_API_KEY",
  "LLM_MODEL",
  "FALLBACK_LLM_BASE_URL",
  "FALLBACK_LLM_API_KEY",
  "FALLBACK_LLM_MODEL",
] as const;
const originalEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;

for (const [key, value] of Object.entries({
  LLM_BASE_URL: "https://primary.test/v1/",
  LLM_API_KEY: "primary-secret",
  LLM_MODEL: "primary-model",
  FALLBACK_LLM_BASE_URL: "https://fallback.test/v1/",
  FALLBACK_LLM_API_KEY: "fallback-secret",
  FALLBACK_LLM_MODEL: "fallback-model",
})) {
  process.env[key] = value;
}

try {
  const requests: Array<{ url: string; authorization: string | null; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("Authorization"),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    if (requests.length === 1) return new Response("", { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const tools = [{ type: "function", function: { name: "run_select" } }];
  const response = await chatCompletion({ model: "ignored", messages: [], tools });
  assert.equal(response.status, 200);
  assert.deepEqual(requests.map(request => request.url), [
    "https://primary.test/v1/chat/completions",
    "https://fallback.test/v1/chat/completions",
  ]);
  assert.equal(requests[0].authorization, "Bearer primary-secret");
  assert.equal(requests[0].body.model, "primary-model");
  assert.equal(requests[1].authorization, "Bearer fallback-secret");
  assert.equal(requests[1].body.model, "fallback-model");
  assert.deepEqual(requests[1].body.tools, tools);

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return new Response("", { status: 400 });
  };
  await assert.rejects(() => chatCompletion({ messages: [] }), /Primary LLM HTTP 400/);
  assert.equal(fetchCalls, 1, "non-retryable client errors must not use fallback");

  fetchCalls = 0;
  globalThis.fetch = async input => {
    fetchCalls++;
    return new Response("", { status: String(input).includes("primary.test") ? 429 : 503 });
  };
  await assert.rejects(
    () => chatCompletion({ messages: [] }),
    /Primary LLM HTTP 429; fallback LLM request failed: HTTP 503/,
  );
  assert.equal(fetchCalls, 2, "a failed fallback must be reported after both providers are tried");

  fetchCalls = 0;
  globalThis.fetch = async input => {
    fetchCalls++;
    if (String(input).includes("primary.test")) throw new Error("network unavailable");
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  assert.equal((await chatCompletion({ messages: [] })).status, 200);
  assert.equal(fetchCalls, 2, "network failures must use the configured fallback");

  console.log("PASS | LLM fallback handles rate limits and preserves tool payloads");
} finally {
  globalThis.fetch = originalFetch;
  for (const key of keys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
}
