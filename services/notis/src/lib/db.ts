import { prismaPg, TRANSACTION_OPTIONS } from "@opencouncil/db/adapter";
import { withErrorsWithoutArguments } from "@opencouncil/ui/lib/prisma-errors";
import { PrismaClient } from "../../generated/client";
import { env } from "@/env.mjs";

// Re-exported so callers can compose raw SQL fragments without reaching past
// this module for the generated client's path.
export { Prisma } from "../../generated/client";

/**
 * Notis's own database. Optional by design: without NOTIS_DATABASE_URL the
 * service runs in the stateless playground-only mode — callers gate on
 * hasNotisDb() and fall back to honest zeros.
 */

const globalForDb = globalThis as unknown as { notisDb?: PrismaClient };

export function hasNotisDb(): boolean {
  return Boolean(env.NOTIS_DATABASE_URL);
}

export function notisDb(): PrismaClient {
  if (!env.NOTIS_DATABASE_URL) {
    throw new Error("NOTIS_DATABASE_URL is not set — guard callers with hasNotisDb()");
  }
  // Reuse across dev hot reloads, same pattern as the main app's prisma singleton.
  // Its errors hold no arguments of the call, such as a phone number or the
  // text of a message: see withErrorsWithoutArguments.
  globalForDb.notisDb ??= withErrorsWithoutArguments(
    new PrismaClient({
      adapter: prismaPg(env.NOTIS_DATABASE_URL),
      transactionOptions: TRANSACTION_OPTIONS,
      log: [{ emit: "event", level: "error" }, { emit: "stdout", level: "warn" }],
    }),
  );
  return globalForDb.notisDb;
}
