import { createEnv } from "@t3-oss/env-nextjs";
import * as z from "zod";

export const env = createEnv({
  server: {
    ANTHROPIC_API_KEY: z.string().min(1),
    // The MCP endpoint the agent researches against. Must be publicly
    // reachable (the MCP connector calls it from Anthropic's side); override
    // to point wakes at a preview deployment.
    NOTIS_MCP_URL: z.url().default("https://opencouncil.gr/mcp"),
    // Base URL of the main OpenCouncil app, for the REST proxies (cities, topics).
    OPENCOUNCIL_BASE_URL: z.url().default("https://opencouncil.gr"),
    // Notis's own database. Optional: without it the service runs in the
    // stateless playground-only mode (admin panel shows honest zeros).
    NOTIS_DATABASE_URL: z.url().optional(),
    // Main-database connection for the notis_* views, as a login user in the
    // notis_reader role. Optional: without it cookie auth fails closed and
    // the playground hides the real-user picker.
    MAIN_DATABASE_URL: z.url().optional(),
    // Override for the main app's session cookie name. Defaults per
    // environment; see src/lib/session-cookie.ts.
    MAIN_SESSION_COOKIE_NAME: z.string().optional(),
    // The bearer token the main app presents on the subscriptions API (the
    // profile switch). Same value on both components. Without it those
    // routes answer 503 — they fail closed, never open.
    NOTIS_SERVICE_TOKEN: z.string().min(32).optional(),
    // Webhook (e.g. Discord) for operational alarms — janitor refusals and
    // failures. Optional: without it alarms only reach the logs.
    NOTIS_ALERT_WEBHOOK_URL: z.url().optional(),
    // Webhook for what waits for a person, such as a support request.
    // Without it these lines go to NOTIS_ALERT_WEBHOOK_URL.
    NOTIS_ALERT_WEBHOOK_URL_TODO: z.url().optional(),
    // The public URL of this service. The support-request line on the alert
    // webhook links to the admin conversation under it. Staging must set its
    // own, like OPENCOUNCIL_BASE_URL and NOTIS_MCP_URL.
    NOTIS_PUBLIC_URL: z.url().default("https://notis.opencouncil.gr"),
    // Bird (WhatsApp). Notis has its OWN webhook subscription and signing
    // key, separate from the main app's — both subscriptions receive all
    // conversation events during rollout and each service filters to the
    // users it serves. All optional: without them inbound webhooks are
    // rejected in production and outbound sends fail visibly.
    BIRD_API_KEY: z.string().optional(),
    BIRD_WORKSPACE_ID: z.string().optional(),
    BIRD_WHATSAPP_CHANNEL_ID: z.string().optional(),
    // Needed to RECOGNIZE (and ignore) SMS conversation events — the
    // workspace-wide subscription delivers them and an unmatched channel id
    // classifies as WhatsApp by default.
    BIRD_SMS_CHANNEL_ID: z.string().optional(),
    BIRD_WEBHOOK_SECRET: z.string().optional(),
    // "off" asks Bird not to rewrite the links in a template send into its
    // brd1.eu short links. Unset (the default) leaves Bird's behaviour as it
    // is, so a deployment can prove the field on staging before production.
    BIRD_SHORT_LINKS: z.enum(["on", "off"]).optional(),
    // Bird template project ids (UUIDs from the Bird dashboard), one per
    // approved shell. A cold send with a missing id fails visibly.
    // demos_checkin has no send path and deliberately no id.
    // The intro a site signup opens with (see agent/templates.ts). Without
    // it the poller holds signups and alerts, rather than enrolling them
    // into a thread that never opens.
    BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO: z.string().optional(),
    BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2: z.string().optional(),
    BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA: z.string().optional(),
    BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS: z.string().optional(),
    BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS: z.string().optional(),
    BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP: z.string().optional(),
  },
  client: {
    // Powers the playground's address search + map. Optional: without it the
    // simulator falls back to free-text location chips.
    NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: z.string().optional(),
    // The commit the build carries, published by /api/health. The app-level
    // variable of the App Platform app sets it for both components.
    NEXT_PUBLIC_BUILD_COMMIT_SHA: z.string().optional(),
  },
  runtimeEnv: {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    NOTIS_MCP_URL: process.env.NOTIS_MCP_URL,
    OPENCOUNCIL_BASE_URL: process.env.OPENCOUNCIL_BASE_URL,
    NOTIS_DATABASE_URL: process.env.NOTIS_DATABASE_URL,
    MAIN_DATABASE_URL: process.env.MAIN_DATABASE_URL,
    MAIN_SESSION_COOKIE_NAME: process.env.MAIN_SESSION_COOKIE_NAME,
    NOTIS_SERVICE_TOKEN: process.env.NOTIS_SERVICE_TOKEN,
    NOTIS_ALERT_WEBHOOK_URL: process.env.NOTIS_ALERT_WEBHOOK_URL,
    NOTIS_ALERT_WEBHOOK_URL_TODO: process.env.NOTIS_ALERT_WEBHOOK_URL_TODO,
    NOTIS_PUBLIC_URL: process.env.NOTIS_PUBLIC_URL,
    BIRD_API_KEY: process.env.BIRD_API_KEY,
    BIRD_WORKSPACE_ID: process.env.BIRD_WORKSPACE_ID,
    BIRD_WHATSAPP_CHANNEL_ID: process.env.BIRD_WHATSAPP_CHANNEL_ID,
    BIRD_SMS_CHANNEL_ID: process.env.BIRD_SMS_CHANNEL_ID,
    BIRD_WEBHOOK_SECRET: process.env.BIRD_WEBHOOK_SECRET,
    BIRD_SHORT_LINKS: process.env.BIRD_SHORT_LINKS,
    BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO,
    BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2,
    BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA,
    BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS,
    BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS,
    BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP,
    NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN,
    NEXT_PUBLIC_BUILD_COMMIT_SHA: process.env.NEXT_PUBLIC_BUILD_COMMIT_SHA,
  },
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  // A blank platform secret (`NOTIS_SERVICE_TOKEN=`) is "unset", not a
  // token of length zero that fails min(32) and stops the service at boot.
  emptyStringAsUndefined: true,
});
