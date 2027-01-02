// Node-only instrumentation. Imported dynamically from src/instrumentation.ts
// inside the `process.env.NEXT_RUNTIME === 'nodejs'` guard so the contents are
// never bundled into the Edge runtime (which would warn about `process.exit`).

import { totalmem } from 'os';
import { getHeapStatistics } from 'v8';
import { registerInitialCache } from '@fortedigital/nextjs-cache-handler/instrumentation';
import CacheHandler from '../cache-handler.mjs';
import prisma from '@/lib/db/prisma';
import { holdsEmails } from '@/lib/deployment';
import { startHeldEmailsSweep } from '@/lib/email/heldEmails';
import { isStorageConfigured } from '@/lib/s3';

const MB = 2 ** 20;
// Without a cgroup limit, Node reports a sentinel near 2^63 or 2^64 bytes, not 0.
const NO_LIMIT_BYTES = 2 ** 60;

export async function runNodeInstrumentation() {
  // `production:start` sets the V8 heap limit to 75% of `os.totalmem()`. On App
  // Platform that is the instance memory, while the cgroup reports no limit, so
  // Node's own `--max-old-space-size-percentage` would allow an unbounded heap.
  // A heap limit above the memory gets the instance killed without a log line,
  // and a limit that the working set reaches freezes it. Record what each
  // instance got, before any await, so a stalled cache handler cannot hide it.
  const heapLimitMb = Math.round(getHeapStatistics().heap_size_limit / MB);
  const totalMb = Math.round(totalmem() / MB);
  const containerBytes = process.constrainedMemory();
  const container = containerBytes > 0 && containerBytes < NO_LIMIT_BYTES ? `${Math.round(containerBytes / MB)} MB` : 'no limit';
  console.info(
    `[instrumentation] V8 heap limit ${heapLimitMb} MB, container memory ${container}, total memory ${totalMb} MB`
  );
  if (heapLimitMb >= totalMb) {
    console.warn(
      `[instrumentation] V8 heap limit ${heapLimitMb} MB is not below the total memory ${totalMb} MB: the instance will be killed before V8 collects garbage hard`
    );
  }

  await registerInitialCache(CacheHandler);

  if (holdsEmails() && isStorageConfigured()) startHeldEmailsSweep();

  // Prisma boot probe.
  //
  // We've seen DO Apps instances come up with no logs and 100% CPU until
  // manually restarted. That was with Prisma 5, and the most plausible cause
  // was its native query engine hanging on the first DB connection (DNS / IPv6
  // / TLS race against the managed Postgres). Prisma 7 has no such engine:
  // node-postgres opens the connection, on the event loop. A connection or a
  // query can still wait on the network, and without an explicit probe that
  // only surfaces on the first incoming request.
  //
  // Forcing one query at boot with a hard timeout converts that wait into a
  // fast, loud failure: the process exits non-zero and the platform restarts
  // the instance instead of leaving it stuck. The timeout is separate from the
  // pool's, which `pool_timeout` in the URL can make longer and which does not
  // limit a query that runs. We skip this in development so a local DB outage
  // doesn't crash the dev server.
  if (process.env.NODE_ENV === 'development') return;

  const TIMEOUT_MS = 15_000;

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(
      () => reject(new Error(`Prisma boot query timed out after ${TIMEOUT_MS}ms`)),
      TIMEOUT_MS
    );
  });

  try {
    // A query, not $connect(): with a driver adapter, $connect() opens no
    // connection and resolves even when the database is unreachable.
    await Promise.race([prisma.$queryRaw`SELECT 1`, timeoutPromise]);
    console.info('[instrumentation] Prisma connected');
  } catch (error) {
    console.error(
      '[instrumentation] Prisma connection failed at boot — exiting so the platform restarts:',
      error
    );
    // Give stderr a tick to flush before exiting.
    setTimeout(() => process.exit(1), 100).unref();
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
