import { existsSync } from 'node:fs'
import type { PrismaConfig } from 'prisma/config'

// The Prisma CLI (migrate, db push, studio, seed) reads its connection from
// here. The app does not: it connects through the driver adapter in
// src/lib/db/createPrismaClient.ts. Migrate needs a direct connection, not the pooled
// one, so DIRECT_URL wins when it is set.
//
// The CLI does not load .env, so this file does, and only when the environment
// names no database. A command that sets one of
// the two URLs cannot get another database from .env.
//
// A type-only import, not defineConfig(): the previews and the seed pipeline
// run this file from a Nix store copy that has no node_modules beside it.
if (!process.env.DATABASE_URL && !process.env.DIRECT_URL && existsSync('.env')) {
    process.loadEnvFile('.env')
}

export default {
    schema: 'prisma/schema.prisma',
    migrations: {
        path: 'prisma/migrations',
        seed: 'tsx prisma/seed.ts',
    },
    datasource: {
        url: process.env.DIRECT_URL || process.env.DATABASE_URL,
    },
} satisfies PrismaConfig
