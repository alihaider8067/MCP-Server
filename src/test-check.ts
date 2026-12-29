import "./env.js";
import { isRelated } from "./check.js";

const cases = [
  ["Top 5 products", true],
  ["Top 5 product of sold out", true],
  ["tell me the employee ID 3 how many terrotioy handle", true],
  ["tell me the Order of Iphone", true],
  ["Aaj mausam kaisa hai", false],
  ["tell me the weather of today and tomorrow is rainy day or sunny day", false],
  ["Top 5 products and today's weather", false],
  ["Create a customer named Test", true],
  ["How to connect MCP in Node.js", false],
] as const;

let failed = false;
for (const [question, expected] of cases) {
  const actual = await isRelated(question);
  console.log(`${actual === expected ? "PASS" : "FAIL"} | ${question}`);
  if (actual !== expected) failed = true;
}
if (failed) process.exitCode = 1;