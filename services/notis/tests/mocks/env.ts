// Test stand-in for src/env.mjs (an ESM file jest's ts-jest transform does
// not parse). Reads process.env at import time so tests can vary values via
// jest.isolateModules — EXCEPT the database URLs: the generated Prisma client
// auto-loads .env on import (before this mock is evaluated), which would put
// the developer's real database URLs back into process.env after jest.setup.js
// cleared them. Unit tests never touch a database, so they stay undefined.
export const env = {
  ANTHROPIC_API_KEY: "test-key",
  NOTIS_MCP_URL: "https://opencouncil.gr/mcp",
  OPENCOUNCIL_BASE_URL: process.env.OPENCOUNCIL_BASE_URL ?? "https://opencouncil.gr",
  NOTIS_DATABASE_URL: undefined,
  MAIN_DATABASE_URL: undefined,
  MAIN_SESSION_COOKIE_NAME: process.env.MAIN_SESSION_COOKIE_NAME,
  NOTIS_SERVICE_TOKEN: process.env.NOTIS_SERVICE_TOKEN,
  NOTIS_ALERT_WEBHOOK_URL: undefined,
  NOTIS_ALERT_WEBHOOK_URL_TODO: undefined,
  NOTIS_PUBLIC_URL: "https://notis.test",
  BIRD_API_KEY: process.env.BIRD_API_KEY,
  BIRD_WORKSPACE_ID: process.env.BIRD_WORKSPACE_ID,
  BIRD_WHATSAPP_CHANNEL_ID: process.env.BIRD_WHATSAPP_CHANNEL_ID,
  BIRD_SMS_CHANNEL_ID: process.env.BIRD_SMS_CHANNEL_ID,
  BIRD_WEBHOOK_SECRET: process.env.BIRD_WEBHOOK_SECRET,
  BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO,
  BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2,
  BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA,
  BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS,
  BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS: process.env.BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS,
  BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP: process.env.BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP,
  NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: undefined,
  NEXT_PUBLIC_BUILD_COMMIT_SHA: undefined as string | undefined,
};
