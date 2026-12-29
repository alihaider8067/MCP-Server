
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import pg from "pg";
import { z } from "zod";
import { isRelated } from "./check.js";

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", e => console.error(e.message));
export const query = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
const reply = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });

export interface ServerOptions {
  enforceGuardrail?: boolean;
}

export function createServer(options: ServerOptions = {}) {
const enforceGuardrail = options.enforceGuardrail !== false;
let questionAllowed = false;
const server = new McpServer(
  { name: "northwind", version: "1.0.0" },
  { instructions:
      "For EVERY user message, call check_question before using any other tool or answering. " +
      "If it says BLOCKED or CHECK FAILED, reply only that you can answer Northwind database questions. " +
      "Never use web search, browsing, external sources, or general knowledge to answer. " +
      "If it says ALLOWED, answer only with Northwind database tools and their results; never invent data." }
);

server.tool(
  "check_question",
  "MUST be called first for every user message. This database-only assistant must never browse the web or answer unrelated questions.",
  {
    question: z.string().describe("The user's current message"),
    history: z.array(z.string()).default([]).describe("Up to 3 earlier user messages"),
  },
  async ({ question, history }) => {
    let text = "BLOCKED. Reply only: I can only answer questions about the database.";
    try {
      if (await isRelated(question, history)) {
        questionAllowed = true;
        text = "ALLOWED. Answer using only the northwind tools.";
      } else {
        questionAllowed = false;
      }
    } catch (e) {
      console.error((e as Error).message);
      questionAllowed = false;
      text = "CHECK FAILED. Do not answer. Say the question could not be checked.";
    }
    return { content: [{ type: "text" as const, text }] };
  }
);

const guarded = (name: string, action: () => Promise<{ content: { type: "text"; text: string }[] }>) =>
  async () => {
    if (enforceGuardrail && !questionAllowed) {
      return reply({ error: `Call check_question first for this user question before using ${name}.` });
    }
    return action();
  };

server.tool("get_schema", "List all database tables and columns", guarded("get_schema", async () => reply(await query(
  `SELECT table_name, string_agg(column_name, ', ' ORDER BY ordinal_position) AS columns
   FROM information_schema.columns WHERE table_schema='public' AND table_name <> 'app_users'
   GROUP BY table_name ORDER BY table_name`))));

server.tool("run_select", "Read any database data with one SELECT query (max 200 rows, use offset for more)",
  { sql: z.string(), offset: z.number().int().min(0).default(0) },
  async ({ sql, offset }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using run_select." });
    const db = await pool.connect();
    try {
      await db.query("BEGIN READ ONLY");
      await db.query("SET LOCAL statement_timeout = 5000");
      // parameters force a single statement
      const r = await db.query(`SELECT * FROM (${sql.trim().replace(/;$/, "")}\n) q LIMIT 200 OFFSET $1`, [offset]);
      return reply(r.rows);
    } catch (e) {
      return reply({ error: (e as Error).message });
    } finally {
      await db.query("ROLLBACK");
      db.release();
    }
  });

server.tool("customer_history", "Order history of a customer (200 rows per call; if 200 come back, call again with a higher offset)",
  { company_name: z.string(), offset: z.number().int().min(0).default(0) },
  async ({ company_name, offset }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using customer_history." });
    return reply(await query(
    `SELECT c.customer_id, c.company_name, o.order_id, o.order_date::text AS order_date,
       p.product_id, p.product_name, d.quantity, d.unit_price, d.discount
     FROM customers c JOIN orders o USING (customer_id)
     JOIN order_details d USING (order_id) JOIN products p USING (product_id)
     WHERE c.company_name ILIKE $1 ORDER BY o.order_date DESC, o.order_id DESC, p.product_id LIMIT 200 OFFSET $2`, [`%${company_name}%`, offset]));
  });

server.tool("top_products", "Top 5 products by quantity sold", guarded("top_products", async () => reply(await query(
  `SELECT p.product_name, SUM(d.quantity) AS total_sold FROM order_details d
   JOIN products p USING (product_id) GROUP BY p.product_name ORDER BY total_sold DESC LIMIT 5`))));

server.tool("find_product", "Find a product with price and stock", { name: z.string() },
  async ({ name }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using find_product." });
    return reply(await query(
    "SELECT product_id, product_name, unit_price, units_in_stock, discontinued FROM products WHERE product_name ILIKE $1",
    [`%${name}%`]));
  });

server.tool("create_customer", "Create a customer (5 letter ID)",
  { customer_id: z.string().length(5), company_name: z.string().max(40), phone: z.string().max(24) },
  async ({ customer_id, company_name, phone }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using create_customer." });
    return reply(await query(
      "INSERT INTO customers (customer_id, company_name, phone) VALUES ($1,$2,$3) RETURNING customer_id, company_name, phone",
      [customer_id.toUpperCase(), company_name, phone]));
  });

server.tool("update_customer_phone", "Update a customer's phone",
  { customer_id: z.string(), phone: z.string().max(24) },
  async ({ customer_id, phone }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using update_customer_phone." });
    const rows = await query(
      "UPDATE customers SET phone=$2 WHERE customer_id=$1 RETURNING customer_id, company_name, phone",
      [customer_id.toUpperCase(), phone]);
    return reply(rows[0] ?? { error: "Customer not found" });
  });

server.tool("create_order", "Create a one-product order and reduce stock. Confirm with the user first.",
  { customer_id: z.string(), product_id: z.number().int(), quantity: z.number().int().positive() },
  async ({ customer_id, product_id, quantity }) => {
    if (enforceGuardrail && !questionAllowed) return reply({ error: "Call check_question first for this user question before using create_order." });
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(1)");
      const p = (await db.query(
        `UPDATE products SET units_in_stock = units_in_stock - $2
         WHERE product_id=$1 AND discontinued=0 AND units_in_stock >= $2 RETURNING unit_price`,
        [product_id, quantity])).rows[0];
      if (!p) throw new Error("Not enough stock or product unavailable");
      const { order_id } = (await db.query(
        `INSERT INTO orders (order_id, customer_id, order_date)
         SELECT COALESCE(MAX(order_id),0)+1, $1, current_date FROM orders RETURNING order_id`,
        [customer_id.toUpperCase()])).rows[0];
      await db.query(
        "INSERT INTO order_details (order_id, product_id, unit_price, quantity, discount) VALUES ($1,$2,$3,$4,0)",
        [order_id, product_id, p.unit_price, quantity]);
      await db.query("COMMIT");
      return reply({ order_id, total: Number((p.unit_price * quantity).toFixed(2)) });
    } catch (e) {
      await db.query("ROLLBACK");
      return reply({ error: (e as Error).message });
    } finally {
      db.release();
    }
  });

return server;
}
