// A server that never answers the login, so the pool gives up after 3 s. The
// default `maxWait` of Prisma, 2 s, would end the wait first, with P2028.
// Prisma runs an array of one query without a transaction, so the arrays hold two.
import net from "node:net";
import { env } from "@/env.mjs";
import { notisDb } from "../db";
import { mainDb } from "../main-db";

jest.mock("@/env.mjs", () => ({ env: {} }));

const sockets: net.Socket[] = [];
const server = net.createServer((socket) => {
  sockets.push(socket);
  socket.on("error", () => {});
});

beforeAll(async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  const url = `postgresql://nobody@127.0.0.1:${port}/none?sslmode=disable&pool_timeout=3`;
  Object.assign(env, { NOTIS_DATABASE_URL: url, MAIN_DATABASE_URL: url });
});

afterAll(async () => {
  sockets.forEach((socket) => socket.destroy());
  await notisDb().$disconnect();
  await mainDb().$disconnect();
  await new Promise((resolve) => server.close(resolve));
  jest.restoreAllMocks();
});

describe("a transaction of the Notis clients, when it waits for a connection", () => {
  it.each([
    ["notisDb(), array", () => notisDb().$transaction([notisDb().notisSubscription.count(), notisDb().notisMessage.count()])],
    ["notisDb(), interactive", () => notisDb().$transaction((tx) => tx.notisSubscription.count())],
    ["mainDb(), array", () => mainDb().$transaction([mainDb().notisUserRow.count(), mainDb().notisUserRow.count()])],
    ["mainDb(), interactive", () => mainDb().$transaction((tx) => tx.notisUserRow.count())],
  ])("waits as long as the pool does: %s", async (_name, run) => {
    await expect(run()).rejects.toThrow("no database connection in time");
  });
});
