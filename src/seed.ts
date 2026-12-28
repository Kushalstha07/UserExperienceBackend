import { db, initDb } from "./db.js";

initDb();

const tables = [
  "provinces",
  "palikas",
  "contracts",
  "payments",
  "users",
  "measurements",
  "bills",
  "paid_bills",
  "documents",
  "questions",
  "published_log",
  "contractor_submissions",
  "contractor_queries",
];
for (const t of tables) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number };
  console.log(`${t}: ${row.n}`);
}
