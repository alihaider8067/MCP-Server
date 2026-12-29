import { config } from "dotenv";
import { readFileSync } from "node:fs";
import pg from "pg";

config({ quiet: true });

const db = new pg.Client({ connectionString: process.env.OWNER_URL || process.env.DATABASE_URL });
await db.connect();
await db.query(readFileSync("db/northwind.sql", "utf8"));
const result = await db.query("SELECT COUNT(*) FROM public.customers");
console.log("Customers:", result.rows[0].count);
await db.end();