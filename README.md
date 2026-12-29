# Northwind MCP

PostgreSQL-backed MCP server for Northwind data with local stdio, remote HTTP/OAuth, and AI guardrails.

## Setup

1. Copy `.env.example` to `.env` and replace every placeholder.
2. Run `npm install`.
3. Run `npm run build`.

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

The local `npm run chat` client checks every question before calling the model and does not provide web-search tools. MCP server instructions also tell compatible AI clients to check every question and never browse. However, an MCP server cannot control a connected AI client's built-in browsing or prevent it from answering from its own knowledge. Disable web search in the AI client's settings; for a hard database-only guarantee, route users through a client that enforces the question check before every model request rather than exposing MCP directly to an unrestricted AI client.

The browser chat at `/` is the guarded client for users who need that guarantee. It authenticates against the Northwind database, checks each question before the answer model runs, exposes only Northwind MCP tools, and asks for confirmation before write operations. Use this browser chat instead of connecting Claude Desktop or another unrestricted AI client directly to `/mcp`.
