import { withoutArguments } from "@opencouncil/ui/lib/prisma-errors";
import { Prisma } from "../../../../../../generated/client";
import { makeFakeDb } from "../../../../../lib/__tests__/fake-db";
import { POST } from "../route";

// The handlers are real. Only the databases are fakes.
jest.mock("@/lib/db", () => ({
  ...jest.requireActual("@/lib/db"),
  hasNotisDb: () => true,
  notisDb: jest.fn(),
}));
jest.mock("@/lib/main-db", () => ({
  hasMainDb: jest.fn(),
  mainDb: jest.fn(),
}));
jest.mock("@/lib/fanout", () => ({
  findUserByPhone: jest.fn(),
  citiesForUser: jest.fn(),
}));

import { notisDb } from "@/lib/db";
import { citiesForUser, findUserByPhone } from "@/lib/fanout";
import { hasMainDb } from "@/lib/main-db";

const PHONE = "+306900000001";

/**
 * A unique violation as notisDb() throws it: Prisma 7 names the index in the
 * error of the driver adapter, and the client keeps that name in `meta.target`.
 */
function uniqueViolation(modelName: string, index: string): unknown {
  return withoutArguments(
    new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "7.10.1",
      meta: {
        modelName,
        driverAdapterError: {
          cause: { originalCode: "23505", kind: "UniqueConstraintViolation", constraint: { index }, table: modelName },
        },
      },
    }),
  );
}

function deliver(): Promise<Response> {
  return POST(
    new Request("https://notis.test/api/webhooks/bird", {
      method: "POST",
      body: JSON.stringify({
        event: "message.created",
        payload: {
          message: {
            id: "bm-1",
            conversationId: "conv-1",
            direction: "incoming",
            from: PHONE,
            body: "Τι ψηφίστηκε χθες;",
          },
        },
      }),
    }),
  );
}

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  (hasMainDb as jest.Mock).mockReturnValue(false);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("POST /api/webhooks/bird", () => {
  it("answers 200 duplicate when a concurrent delivery stored the message first", async () => {
    const db = makeFakeDb({
      subscriptions: [{ id: "sub1", userId: "user1", phone: PHONE, status: "active", birdConversationId: "conv-1" }],
    });
    const create = jest
      .spyOn(db.notisMessage, "create")
      .mockRejectedValue(uniqueViolation("NotisMessage", "NotisMessage_birdMessageId_key"));
    (notisDb as jest.Mock).mockReturnValue(db);

    const response = await deliver();

    expect(create).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, action: "duplicate" });
  });

  it("answers 500 on a violation of another unique index, so that Bird sends the message again", async () => {
    // A first message: the handler enrolls the reader, and another request did so first.
    (hasMainDb as jest.Mock).mockReturnValue(true);
    (findUserByPhone as jest.Mock).mockResolvedValue({ id: "user1", name: "Μαρία" });
    (citiesForUser as jest.Mock).mockResolvedValue([]);
    const db = makeFakeDb();
    const upsert = jest
      .spyOn(db.notisSubscription, "upsert")
      .mockRejectedValue(uniqueViolation("NotisSubscription", "NotisSubscription_userId_key"));
    (notisDb as jest.Mock).mockReturnValue(db);

    const response = await deliver();

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "handler failed" });
  });
});
