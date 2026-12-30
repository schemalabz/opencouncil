import { existsSync } from "node:fs";
import type { PrismaConfig } from "prisma/config";

// The Prisma CLI reads its connection from here; the service itself connects
// through the driver adapter in src/lib/db.ts. Migrations belong to
// prisma/schema.prisma only. prisma/main-views.prisma is generate-only (see
// its header), so it needs no connection and is generated with --schema.
//
// The CLI does not load .env, so this file does, when the environment does not
// name the database.
//
// A type-only import, not defineConfig(): the preview runs this file from the
// Nix store copy of the build, which has no prisma package beside it.
if (!process.env.NOTIS_DATABASE_URL && existsSync(".env")) {
  process.loadEnvFile(".env");
}

export default {
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.NOTIS_DATABASE_URL,
  },
} satisfies PrismaConfig;
