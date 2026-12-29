import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createGatewayServer } from "./gateway.js";

const server = createGatewayServer();
const client = new Client({ name: "gateway-test", version: "1.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

await server.connect(serverTransport);
await client.connect(clientTransport);

try {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["ask_northwind"]);

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: "NO" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const result = await client.callTool({
      name: "ask_northwind",
      arguments: { question: "What's the weather today?" },
    }, CallToolResultSchema);
    const text = CallToolResultSchema.parse(result).content
      .map(item => item.type === "text" ? item.text : "")
      .join("\n");
    assert.equal(text, "I can only answer questions about the Northwind database.");
    assert.equal(fetchCalls, 1, "an unrelated question must not reach the answer model");
  } finally {
    globalThis.fetch = originalFetch;
  }
} finally {
  await client.close();
  await server.close();
}

console.log("PASS | Remote gateway exposes only ask_northwind");
