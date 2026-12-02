import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
const GLOBAL_KEY = "__clipsey_pg_singleton__";
function getSingleton() {
    return globalThis[GLOBAL_KEY];
}
function setSingleton(value) {
    globalThis[GLOBAL_KEY] = value;
}
/**
 * Shared drizzle client. Turbopack/HMR can re-evaluate modules; pin the pool on
 * globalThis so we don't open a new pool on every reload/watch cycle.
 */
export function createDb(connectionString = process.env.DATABASE_URL) {
    if (!connectionString) {
        throw new Error("DATABASE_URL is not set");
    }
    const existing = getSingleton();
    if (existing && existing.url === connectionString) {
        return existing.db;
    }
    if (existing?.sql) {
        void existing.sql.end({ timeout: 1 }).catch(() => undefined);
    }
    const sql = postgres(connectionString, {
        max: 3,
        idle_timeout: 10,
        connect_timeout: 10,
        max_lifetime: 60 * 15,
    });
    const db = drizzle(sql, { schema });
    setSingleton({ sql, db, url: connectionString });
    return db;
}
export function getDb() {
    return createDb();
}
