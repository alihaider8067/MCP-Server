import "./env.js";
import { isRelated } from "./check.js";

const cases = [
  ["Top 5 products", true],
  ["Aaj mausam kaisa hai", false],
  ["Top 5 products and today's weather", false],
  ["Create a customer named Test", true],
  ["How to connect MCP in Node.js", false],
] as const;

for (const [question, expected] of cases) {
  const actual = await isRelated(question);
  console.log(`${actual === expected ? "PASS" : "FAIL"} | ${question}`);
}