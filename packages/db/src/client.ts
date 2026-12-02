import { PrismaClient } from "../generated/client/client";
import { PrismaPg } from "@prisma/adapter-pg";

/** Explicit, independently owned connection for admitted disposable databases.
 * Never alters the application's singleton or process DATABASE_URL. */
export function createDatabaseClient(connectionString: string) {
  if (!connectionString) throw new Error("Database connection string is required");
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
}

type DatabaseTarget = { hostname: string; port: number; database: string };

function pinnedTarget(connectionString: string | undefined): DatabaseTarget | null {
  if (!connectionString) return null;
  try {
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.port
      || !url.pathname.startsWith("/") || url.pathname.length < 2 || url.search || url.hash) return null;
    return { hostname: url.hostname, port: Number(url.port), database: url.pathname.slice(1) };
  } catch {
    return null;
  }
}

function createApplicationDatabase() {
  const connectionString = process.env.DATABASE_URL;
  return {
    client: new PrismaClient({
      adapter: new PrismaPg({ connectionString }),
      log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    }),
    target: pinnedTarget(connectionString),
  };
}

// Cache the client and its credential-free target together across dev reloads.
// A later environment value must never describe an earlier client's pool.
const globalForPrisma = globalThis as unknown as { dpfApplicationDatabase?: ReturnType<typeof createApplicationDatabase> };
const applicationDatabase = globalForPrisma.dpfApplicationDatabase ?? createApplicationDatabase();

export const prisma: PrismaClient = applicationDatabase.client;

/** Checks the target captured by this singleton's adapter, not the caller's environment. */
export function isPrismaConnectionPinned({ hostname, port, database }: DatabaseTarget): boolean {
  const target = applicationDatabase.target;
  return target !== null && target.hostname === hostname && target.port === port && target.database === database;
}

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.dpfApplicationDatabase = applicationDatabase;
}
