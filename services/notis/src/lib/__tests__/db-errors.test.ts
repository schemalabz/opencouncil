// No database: the datasource is a closed local port, so a valid call fails
// with "Can't reach database server", which Prisma emits as an error event.
// `select` with `include` makes the client reject a call before it opens a
// connection, with an error that prints the whole call.
import { format, formatWithOptions } from "node:util";
import { prismaPg } from "@opencouncil/db/adapter";
import { PrismaClient } from "../../../generated/client";
import { PrismaClient as MainViewsClient } from "../../../generated/main-client";
import { notisDb } from "../db";
import { mainDb } from "../main-db";

const CLOSED_PORT = "postgresql://nobody@127.0.0.1:1/none";

jest.mock("@/env.mjs", () => ({
  env: {
    NOTIS_DATABASE_URL: "postgresql://nobody@127.0.0.1:1/none",
    MAIN_DATABASE_URL: "postgresql://nobody@127.0.0.1:1/none",
  },
}));

// Country code 999 is not assigned, so this is no reader's number.
const CANARY_PHONE = "+99900000077";

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

/** Every level, and the whole of each argument: a log exporter does not stop at depth 2 as format() does. */
function captureConsole(): () => string {
  const lines: string[] = [];
  for (const method of CONSOLE_METHODS) {
    jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(formatWithOptions({ depth: Infinity }, ...args));
    });
  }
  return () => lines.join("\n");
}

const caught = (call: () => Promise<unknown>) =>
  Promise.resolve()
    .then(call)
    .then(
      () => null,
      (error: unknown) => error,
    );

const rejectedSubscriptionCall = (db: PrismaClient) =>
  caught(() =>
    db.notisSubscription.findMany({ where: { phone: CANARY_PHONE }, select: { id: true }, include: {} } as never),
  );
const rejectedUserCall = (db: MainViewsClient) =>
  caught(() => db.notisUserRow.findMany({ where: { phone: CANARY_PHONE }, select: { userId: true }, include: {} } as never));

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the Notis Prisma clients", () => {
  it("control: a plain generated client prints the arguments of a rejected call", async () => {
    expect(format(await rejectedSubscriptionCall(new PrismaClient({ adapter: prismaPg(CLOSED_PORT) })))).toContain(
      CANARY_PHONE,
    );
    expect(format(await rejectedUserCall(new MainViewsClient({ adapter: prismaPg(CLOSED_PORT) })))).toContain(CANARY_PHONE);
  });

  it.each([
    ["notisDb()", () => rejectedSubscriptionCall(notisDb())],
    ["mainDb()", () => rejectedUserCall(mainDb())],
  ])("%s throws a rejected call without its arguments", async (_name, run) => {
    const output = captureConsole();

    const error = await run();

    expect((error as Error).name).toBe("PrismaClientValidationError");
    expect(format(error)).toContain("findMany()` invocation");
    expect(`${format(error)}\n${output()}`).not.toContain(CANARY_PHONE);
  });

  it.each([
    ["notisDb()", () => caught(() => notisDb().notisSubscription.findMany({ where: { phone: CANARY_PHONE } }))],
    ["mainDb()", () => caught(() => mainDb().notisUserRow.findMany({ where: { phone: CANARY_PHONE } }))],
  ])("%s writes Prisma's error event once, as a summary on one line", async (_name, run) => {
    const output = captureConsole();

    const error = await run();

    expect((error as { code?: string }).code).toBe("P1001");
    expect(`${format(error)}\n${output()}`).not.toContain(CANARY_PHONE);
    const lines = output()
      .split("\n")
      .filter((line) => line.includes("prisma:error"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^prisma:error Invalid `[^`]*findMany\(\)` invocation in Can't reach database server at 127\.0\.0\.1:1/,
    );
    // Nothing else of Prisma's message: no source location, no code frame.
    expect(output()).not.toMatch(/db-errors\.test\.ts|→/);
  });
});
