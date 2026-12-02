import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
export type Db = ReturnType<typeof drizzle<typeof schema>>;
/**
 * Shared drizzle client. Turbopack/HMR can re-evaluate modules; pin the pool on
 * globalThis so we don't open a new pool on every reload/watch cycle.
 */
export declare function createDb(connectionString?: string | undefined): import("drizzle-orm/postgres-js").PostgresJsDatabase<typeof schema> & {
    $client: postgres.Sql<{}>;
};
export declare function getDb(): import("drizzle-orm/postgres-js").PostgresJsDatabase<typeof schema> & {
    $client: postgres.Sql<{}>;
};
