import "./env.js";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { isRelated } from "./check.js";

const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = process.env;
const WRITE_TOOLS = ["create_customer", "update_customer_phone", "create_order"];

// Login first; the MCP server starts only after this. The password is not shown.
let muted = false;
const output = new Writable({ write(chunk, _enc, done) { if (!muted) process.stdout.write(chunk); done(); } });
const rl = createInterface({ input: process.stdin, output, terminal: true });
const user = (await rl.question("Username: ")).trim();
process.stdout.write("Password: ");
muted = true;
const password = await rl.question("");
muted = false;
process.stdout.write("\n");

const mcp = new Client({ name: "northwind-chat", version: "1.0.0" });
try {
  await mcp.connect(new StdioClientTransport({
  command: process.execPath,
  args: ["--import", "tsx", "src/stdio.ts"],
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...getDefaultEnvironment(), MCP_USER: user, MCP_PASSWORD: password },
}));
} catch {
  console.error("Login failed or the server could not start.");
  process.exit(1);
}

// Don't expose check_question to the LLM: the check is enforced here in code
const tools = (await mcp.listTools()).tools
  .filter(t => t.name !== "check_question")
  .map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

async function llm(messages: any[], retries = 3): Promise<any> {
  const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify({ model: LLM_MODEL, temperature: 0, messages, tools }),
  });
  if (res.status === 429 && retries > 0) {
    const wait = Number(res.headers.get("retry-after")) || 7;
    console.log(`Rate limit, ${wait}s waiting...`);
    await new Promise(r => setTimeout(r, wait * 1000));
    return llm(messages, retries - 1);
  }
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${await res.text()}`);
  const data: any = await res.json();
  return data.choices[0].message;
}

const messages: any[] = [{ role: "system", content:
  "You answer only questions about the Northwind database using the provided tools. " +
  "Never use web search, browsing, external sources, or general knowledge. Never invent data. " +
  "Reply in the user's language. If a name is not found, retry with a likely spelling correction." }];
const asked: string[] = [];

console.log('Type your question ("exit" to quit)');
while (true) {
  const question = (await rl.question("\n> ")).trim();
  if (question === "exit") break;
  if (!question) continue;
  const start = messages.length;
  try {
    if (!(await isRelated(question, asked))) {
      console.log("I can only answer questions about the database.");
      continue;
    }
    asked.push(question);
    messages.push({ role: "user", content: question });
    for (let step = 0; step < 6; step++) {
      const m = await llm(messages);
      messages.push({ role: "assistant", content: m.content ?? "", ...(m.tool_calls && { tool_calls: m.tool_calls }) });
      if (!m.tool_calls) { console.log(m.content); break; }
      for (const call of m.tool_calls) {
        const name = call.function.name;
        const args = JSON.parse(call.function.arguments || "{}");
        let text = "User cancelled this action.";
        const ok = !WRITE_TOOLS.includes(name) ||
          (await rl.question(`${name} ${JSON.stringify(args)} - proceed? (y/n) `)).trim().toLowerCase() === "y";
        if (ok) {
          const result: any = await mcp.callTool({ name, arguments: args });
          text = result.content.map((c: any) => c.text ?? "").join("\n").slice(0, 8000);
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: text });
      }
    }
  } catch (e) {
    messages.length = start;
    console.error((e as Error).message);
  }
}
rl.close();
await mcp.close();