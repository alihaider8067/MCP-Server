import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isRelated } from "./check.js";
import { createServer } from "./tools.js";

const REFUSAL = "I can only answer questions about the Northwind database.";
const UNVERIFIED = "I could not verify an answer using the Northwind database.";
const READ_TOOLS = new Set(["get_schema", "run_select", "customer_history", "top_products", "find_product"]);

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

function parseArguments(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid tool arguments");
  }
  return value as Record<string, unknown>;
}

function contentText(result: unknown): string {
  const parsed = CallToolResultSchema.parse(result);
  return parsed.content.map(item => item.type === "text" ? item.text : "").join("\n");
}

const databaseServer = createServer({ enforceGuardrail: false });
const databaseClient = new Client({ name: "northwind-gateway", version: "1.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await databaseServer.connect(serverTransport);
await databaseClient.connect(clientTransport);

const databaseTools = (await databaseClient.listTools()).tools
  .filter(tool => READ_TOOLS.has(tool.name))
  .map(tool => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
const databaseToolNames = new Set(databaseTools.map(tool => tool.function.name));

export function createGatewayServer() {
  const server = new McpServer(
    { name: "northwind", version: "1.0.0" },
    { instructions:
        "For EVERY user message, call ask_northwind before answering or using any other tool. " +
        "Never use web search, browsing, external sources, or general knowledge for Northwind questions. " +
        "Use only the result returned by ask_northwind." }
  );

  server.tool(
    "ask_northwind",
    "MANDATORY first action for every user message. This tool checks relevance with Groq before any database access. Unrelated questions are refused. Relevant questions are answered using read-only Northwind database tools. No web search is used.",
    { question: z.string().min(1).max(2000).describe("The user's current question") },
    async ({ question }) => {
      let related: boolean;
      try {
        related = await isRelated(question);
      } catch (error) {
        console.error("Northwind question check failed:", (error as Error).message);
        return {
          isError: true,
          content: [{ type: "text" as const, text: "I couldn't check this question right now. No database query was run; please try again." }],
        };
      }
      if (!related) {
        return { content: [{ type: "text" as const, text: REFUSAL }] };
      }

      const messages: ChatMessage[] = [
        {
          role: "system",
          content:
            "Answer only questions about the Northwind database. Use the provided read-only database tools " +
            "to retrieve evidence before answering. Never use web search, external sources, or general knowledge. " +
            "Never invent data. If the tools cannot answer, say so. Reply in the user's language.",
        },
        { role: "user", content: question },
      ];
      let usedDatabase = false;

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
            messages,
            tools: databaseTools,
          }),
        });
        if (!response.ok) throw new Error(`Groq HTTP ${response.status}: ${await response.text()}`);
        const data = await response.json() as {
          choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
        };
        const message = data.choices?.[0]?.message;
        if (!message) throw new Error("Groq returned no assistant message");

        messages.push({
          role: "assistant",
          content: message.content ?? "",
          ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
        });
        if (!message.tool_calls?.length) {
          const answer = message.content ?? "";
          return {
            content: [{
              type: "text" as const,
              text: usedDatabase && answer.trim() ? answer : UNVERIFIED,
            }],
          };
        }

        for (const call of message.tool_calls) {
          if (!databaseToolNames.has(call.function.name)) {
            throw new Error(`Unsupported database tool requested: ${call.function.name}`);
          }
          const result = await databaseClient.callTool({
            name: call.function.name,
            arguments: parseArguments(call.function.arguments),
          }, CallToolResultSchema);
          usedDatabase = true;
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: contentText(result),
          });
        }
      }

      throw new Error("Too many database tool-call steps");
    },
  );

  return server;
}
