import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import express, { type Request } from "express";
import { isRelated } from "./check.js";
import { createServer, query } from "./tools.js";

const REFUSAL = "I can only answer questions about the Northwind database.";
const WRITE_TOOLS = new Set(["create_customer", "update_customer_phone", "create_order"]);
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface PendingCall {
  id: string;
  call: ToolCall;
  remaining: ToolCall[];
}

interface ChatSession {
  expiresAt: number;
  asked: string[];
  messages: ChatMessage[];
  pending?: PendingCall;
}

const sessions = new Map<string, ChatSession>();
const attempts = new Map<string, { count: number; resetAt: number }>();
const secureCookie = new URL(process.env.BASE_URL || "http://localhost").protocol === "https:";
const cookieOptions = `HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secureCookie ? "; Secure" : ""}`;
const cookieName = "northwind_session";

function cookieToken(req: Request): string | undefined {
  const cookie = req.get("cookie");
  if (!cookie) return undefined;
  const pair = cookie.split(";").map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`));
  return pair?.slice(cookieName.length + 1);
}

function getSession(req: Request): ChatSession | undefined {
  const token = cookieToken(req);
  const session = token ? sessions.get(token) : undefined;
  if (!session || session.expiresAt <= Date.now()) {
    if (token) sessions.delete(token);
    return undefined;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return session;
}

function contentText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const parsed = CallToolResultSchema.parse(result);
  return parsed.content.map(item => item.type === "text" ? item.text : "").join("\n");
}

function parseArguments(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid tool arguments");
  }
  return value as Record<string, unknown>;
}

const systemMessage: ChatMessage = {
  role: "system",
  content:
    "Answer only questions about the Northwind database using the provided tools. " +
    "Never use web search, browsing, external sources, or general knowledge. Never invent data. " +
    "Reply in the user's language.",
};

const app = express.Router();
app.use(express.json({ limit: "8kb" }));

app.get("/", (_req, res) => {
  res.type("html").send(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Northwind database chat</title>
<style>
body{font:16px system-ui;max-width:760px;margin:8vh auto;padding:0 18px;color:#172033}
form{display:flex;gap:8px;margin:12px 0}input,button{font:inherit;padding:10px}
input{flex:1;min-width:0}button{cursor:pointer}#chat{white-space:pre-wrap;line-height:1.5}
.msg{border-bottom:1px solid #ddd;padding:12px 0}.error{color:#a00}
</style>
<h1>Northwind database</h1>
<form id="login"><input name="username" autocomplete="username" placeholder="Username" required>
<input name="password" type="password" autocomplete="current-password" placeholder="Password" required>
<button>Sign in</button></form>
<section id="workspace" hidden><div id="chat" aria-live="polite"></div>
<form id="ask"><input name="question" placeholder="Ask about Northwind data" maxlength="2000" required>
<button>Ask</button></form><button id="logout" type="button">Sign out</button></section>
<script>
const login=document.querySelector("#login"), workspace=document.querySelector("#workspace");
const chat=document.querySelector("#chat"), ask=document.querySelector("#ask");
function show(text,who="Northwind"){const p=document.createElement("p");p.className="msg";p.textContent=who+": "+text;chat.append(p)}
async function post(path,data){const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});const d=await r.json();if(!r.ok)throw Error(d.error||"Request failed");return d}
async function confirmPending(data){while(data.confirmation){const c=data.confirmation;const ok=window.confirm("Allow "+c.name+"?\\n"+JSON.stringify(c.arguments));data=await post("/api/confirm",{id:c.id,approved:ok})}if(data.answer)show(data.answer)}
async function checkSession(){try{await fetch("/api/me").then(r=>{if(!r.ok)throw Error();workspace.hidden=false;login.hidden=true})}catch{}}
login.addEventListener("submit",async e=>{e.preventDefault();try{const f=new FormData(login);await post("/api/login",{username:f.get("username"),password:f.get("password")});login.reset();login.hidden=true;workspace.hidden=false}catch(err){alert(err.message)}});
ask.addEventListener("submit",async e=>{e.preventDefault();const input=ask.elements.question;const question=input.value.trim();if(!question)return;show(question,"You");input.value="";try{await confirmPending(await post("/api/chat",{question}))}catch(err){show(err.message,"Error")}});
document.querySelector("#logout").addEventListener("click",async()=>{await post("/api/logout",{});workspace.hidden=true;login.hidden=false;chat.replaceChildren()});
checkSession();
</script></html>`);
});

app.get("/api/me", (req, res) => {
  if (!getSession(req)) { res.status(401).json({ error: "Sign in required" }); return; }
  res.json({ ok: true });
});

app.post("/api/login", async (req, res) => {
  const ip = req.ip ?? "unknown";
  let attempt = attempts.get(ip);
  if (!attempt || attempt.resetAt <= Date.now()) {
    attempt = { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    attempts.set(ip, attempt);
  }
  if (++attempt.count > 10) { res.status(429).json({ error: "Too many login attempts. Try again later." }); return; }

  const { username, password } = req.body as { username?: unknown; password?: unknown };
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    res.status(400).json({ error: "Username and password are required" });
    return;
  }
  try {
    const [row] = await query("SELECT check_login($1, $2) AS ok", [username, password]);
    if (!row?.ok) { res.status(401).json({ error: "Wrong username or password" }); return; }
  } catch (error) {
    console.error("Web login failed:", (error as Error).message);
    res.status(503).json({ error: "Database login could not be checked" });
    return;
  }

  const token = randomUUID();
  sessions.set(token, {
    expiresAt: Date.now() + SESSION_TTL_MS,
    asked: [],
    messages: [systemMessage],
  });
  res.setHeader("Set-Cookie", `${cookieName}=${token}; ${cookieOptions}`);
  res.json({ ok: true });
});

app.post("/api/logout", (req, res) => {
  const token = cookieToken(req);
  if (token) sessions.delete(token);
  res.setHeader("Set-Cookie", `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookie ? "; Secure" : ""}`);
  res.json({ ok: true });
});

app.post("/api/chat", async (req, res) => {
  const session = getSession(req);
  if (!session) { res.status(401).json({ error: "Sign in required" }); return; }
  const question = req.body?.question;
  if (typeof question !== "string" || !question.trim() || question.length > 2000) {
    res.status(400).json({ error: "Question must contain 1 to 2000 characters" });
    return;
  }
  if (session.pending) { res.status(409).json({ error: "Confirm or cancel the pending action first" }); return; }

  try {
    if (!(await isRelated(question, session.asked))) {
      res.json({ answer: REFUSAL });
      return;
    }
    session.asked.push(question);
    session.asked = session.asked.slice(-3);
    session.messages.push({ role: "user", content: question });
    if (session.messages.length > 41) session.messages.splice(1, session.messages.length - 41);
    res.json(await continueChat(session));
  } catch (error) {
    console.error("Guarded chat failed:", (error as Error).message);
    res.status(502).json({ error: "The question could not be checked or answered right now" });
  }
});

app.post("/api/confirm", async (req, res) => {
  const session = getSession(req);
  if (!session) { res.status(401).json({ error: "Sign in required" }); return; }
  const pending = session.pending;
  if (!pending || req.body?.id !== pending.id || typeof req.body?.approved !== "boolean") {
    res.status(400).json({ error: "Invalid or expired confirmation" });
    return;
  }
  session.pending = undefined;

  try {
    if (req.body.approved) {
      const result = await mcpClient.callTool({
        name: pending.call.function.name,
        arguments: parseArguments(pending.call.function.arguments),
      }, CallToolResultSchema);
      session.messages.push({
        role: "tool",
        tool_call_id: pending.call.id,
        content: contentText(result),
      });
    } else {
      session.messages.push({
        role: "tool",
        tool_call_id: pending.call.id,
        content: "User cancelled this action.",
      });
    }
    const next = await processCalls(session, pending.remaining);
    res.json(next ?? await continueChat(session));
  } catch (error) {
    console.error("Confirmed tool call failed:", (error as Error).message);
    res.status(502).json({ error: "The requested database action failed" });
  }
});

const mcpServer = createServer({ enforceGuardrail: false });
const mcpClient = new Client({ name: "northwind-guarded-web", version: "1.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await mcpServer.connect(serverTransport);
await mcpClient.connect(clientTransport);
const availableTools = (await mcpClient.listTools()).tools
  .filter(tool => tool.name !== "check_question")
  .map(tool => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));

async function continueChat(session: ChatSession): Promise<Record<string, unknown>> {
  for (let step = 0; step < 6; step++) {
    const response = await fetch(`${process.env.LLM_BASE_URL}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(60_000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.LLM_MODEL,
        temperature: 0,
        messages: session.messages,
        tools: availableTools,
      }),
    });
    if (!response.ok) throw new Error(`Groq HTTP ${response.status}: ${await response.text()}`);
    const data = await response.json() as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
    };
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("Groq returned no assistant message");
    session.messages.push({
      role: "assistant",
      content: message.content ?? "",
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    });
    if (!message.tool_calls?.length) return { answer: message.content ?? "" };
    const pending = await processCalls(session, message.tool_calls);
    if (pending) return pending;
  }
  throw new Error("Too many tool-call steps");
}

async function processCalls(session: ChatSession, calls: ToolCall[]): Promise<Record<string, unknown> | undefined> {
  for (let index = 0; index < calls.length; index++) {
    const call = calls[index];
    if (WRITE_TOOLS.has(call.function.name)) {
      const pending: PendingCall = {
        id: randomUUID(),
        call,
        remaining: calls.slice(index + 1),
      };
      session.pending = pending;
      return { confirmation: { id: pending.id, name: call.function.name, arguments: parseArguments(call.function.arguments) } };
    }
    if (!availableTools.some(tool => tool.function.name === call.function.name)) {
      throw new Error(`Unsupported tool requested: ${call.function.name}`);
    }
    const result = await mcpClient.callTool({
      name: call.function.name,
      arguments: parseArguments(call.function.arguments),
    }, CallToolResultSchema);
    session.messages.push({
      role: "tool",
      tool_call_id: call.id,
      content: contentText(result),
    });
  }
  return undefined;
}

export default app;
