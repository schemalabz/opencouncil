import { prismaPg, TRANSACTION_OPTIONS } from "@opencouncil/db/adapter";
import { withErrorsWithoutArguments } from "@opencouncil/ui/lib/prisma-errors";
import { PrismaClient as MainViewsClient } from "../../generated/main-client";
import { env } from "@/env.mjs";

/**
 * Read access to the main database's notis_* views, connected as a login user
 * in the notis_reader role (SELECT on the five views, nothing else). Optional:
 * without MAIN_DATABASE_URL cookie auth fails closed and the playground hides
 * the real-user picker.
 */

const globalForMainDb = globalThis as unknown as { notisMainDb?: MainViewsClient };

export function hasMainDb(): boolean {
  return Boolean(env.MAIN_DATABASE_URL);
}

export function mainDb(): MainViewsClient {
  if (!env.MAIN_DATABASE_URL) {
    throw new Error("MAIN_DATABASE_URL is not set — guard callers with hasMainDb()");
  }
  // Its queries can take a phone number: see withErrorsWithoutArguments.
  globalForMainDb.notisMainDb ??= withErrorsWithoutArguments(
    new MainViewsClient({
      adapter: prismaPg(env.MAIN_DATABASE_URL),
      transactionOptions: TRANSACTION_OPTIONS,
      log: [{ emit: "event", level: "error" }, { emit: "stdout", level: "warn" }],
    }),
  );
  return globalForMainDb.notisMainDb;
}
