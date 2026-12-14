import "dotenv/config";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const sql = postgres(url, { max: 1 });
await sql`CREATE EXTENSION IF NOT EXISTS vector`;
console.log("vector extension ready");
await sql.end({ timeout: 5 });
