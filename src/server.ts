import app from "./app.js";
import { initDb } from "./db.js";

initDb();

const PORT = Number(process.env.PORT ?? 4317);
app.listen(PORT, () => {
  console.log(`[civictrack-backend] listening on http://127.0.0.1:${PORT}`);
});
