/**
 * The webhooks of the alerts in the real src/env.mjs. Every other test gets
 * tests/mocks/env.ts, and Jest cannot load the ESM-only @t3-oss/env-nextjs, so
 * this loads the file in a child Node process.
 */
import { spawnSync } from "child_process";
import path from "path";
import { ALERT_WEBHOOKS } from "../alert";

describe("src/env.mjs: the webhooks of the alerts", () => {
  // A variable that env.mjs drops or mixes up is silent in production: its
  // alerts go to another channel. The list decides which variables count.
  const names = Object.values(ALERT_WEBHOOKS);
  const webhooks = Object.fromEntries(names.map((name) => [name, `https://discord.test/${name}`]));

  it("gives each variable its own value", () => {
    const script = "const { env } = await import('./src/env.mjs');"
      + ` console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((name) => [name, env[name]]))));`;
    const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: path.resolve(__dirname, "../../.."),
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "production", ANTHROPIC_API_KEY: "a", ...webhooks },
      encoding: "utf8",
    });
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(webhooks);
  });
});
