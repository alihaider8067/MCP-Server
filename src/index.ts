import "./env.js";
import { randomUUID } from "node:crypto";
import express from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { provider, loginRouter } from "./auth.js";
import { createGatewayServer } from "./gateway.js";
import guardedWeb from "./web.js";

const port = Number(process.env.PORT) || 3000;
const base = new URL(process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`);
const mcpUrl = new URL("/mcp", base);

const app = express();
app.set("trust proxy", 1);
app.use(mcpAuthRouter({ provider, issuerUrl: base, resourceServerUrl: mcpUrl }));
app.use(loginRouter);
app.use(guardedWeb);

const auth = requireBearerAuth({
  verifier: provider,
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
});

const sessions = new Map<string, { server: ReturnType<typeof createGatewayServer>; transport: StreamableHTTPServerTransport }>();

app.post("/mcp", auth, express.json(), async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  if (sessionId) {
    const session = sessions.get(sessionId);
    if (!session) { res.status(404).json({ error: "Unknown MCP session" }); return; }
    await session.transport.handleRequest(req, res, req.body);
    return;
  }

  const server = createGatewayServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
  const createdId = res.getHeader("mcp-session-id");
  if (typeof createdId === "string") sessions.set(createdId, { server, transport });
});

app.get("/mcp", auth, async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  const session = sessionId ? sessions.get(sessionId) : undefined;
  if (!session) { res.status(404).json({ error: "Unknown MCP session" }); return; }
  await session.transport.handleRequest(req, res);
});

app.delete("/mcp", auth, async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  if (!sessionId) { res.status(404).json({ error: "Unknown MCP session" }); return; }
  const session = sessions.get(sessionId);
  if (!session) { res.status(404).json({ error: "Unknown MCP session" }); return; }
  await session.transport.handleRequest(req, res);
  await session.transport.close();
  await session.server.close();
  sessions.delete(sessionId);
});

app.all("/mcp", auth, (_req, res) => { res.status(405).end(); });

app.listen(port, () => console.log(`MCP server: ${mcpUrl.href}`));
