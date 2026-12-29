# Northwind MCP

PostgreSQL-backed MCP server for Northwind data with local stdio, remote HTTP/OAuth, and AI guardrails.

## Setup

1. Copy `.env.example` to `.env` and replace every placeholder.
2. Run `npm install`.
3. Run `npm run build`.

The optional `FALLBACK_LLM_BASE_URL`, `FALLBACK_LLM_API_KEY`, and
`FALLBACK_LLM_MODEL` settings configure a second OpenAI-compatible provider.
When configured, the server switches to it if the primary LLM returns HTTP 429,
a 5xx response, or a network/timeout error. The fallback must support chat
completions and tool calling. Configure the same variables in production.

For a fresh Neon database:

1. Run `db/northwind.sql` as the database owner.
2. In `db/users.sql`, replace `CHANGE_ME_USERNAME` and `CHANGE_ME_PASSWORD`, then run it as the database owner.
3. Run `db/db-user.sql` with `CHANGE_ME` replaced by the MCP application's password.
4. Set `MCP_USER` and `MCP_PASSWORD` to the database login credentials in `.env`.

Do not use the database owner credentials for `MCP_USER` and `MCP_PASSWORD`.

## Run

- Local stdio client: `npm run chat`
- Direct stdio server: `npm run start:stdio`
- Guarded local/production browser chat: `npm start` (open `http://localhost:3000`)
- Remote MCP for compatible AI clients: `npm run start:http` (endpoint `/mcp`)
- Debug database login: `npm run debug`
- Guardrail test: `npm run test:check`

Set `BASE_URL` to the public HTTPS URL in production. The MCP endpoint is `/mcp`.

## Client guardrails

The remote `/mcp` endpoint exposes one tool, `ask_northwind`. It checks every submitted question with the configured LLM guard first, refuses unrelated questions, and answers related questions using read-only Northwind tools. The answer model is not given web-search tools. The MCP instructions tell compatible clients to call `ask_northwind` before answering or using another tool.

An MCP server cannot control a connected AI client's built-in browsing or prevent it from answering from its own knowledge if it ignores the instructions or skips the tool. Keeping web search enabled is therefore best-effort: the gateway protects database access whenever `ask_northwind` is called, but cannot guarantee the client will call it first.

The browser chat at `/` separately checks each question before the answer model runs and asks for confirmation before write operations. The remote MCP gateway is read-only; use the browser chat or local guarded client for database changes.
