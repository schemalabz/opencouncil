import { POLLER_INTERVAL_LABEL } from "@/lib/cadence";
import { getAdminSession } from "@/lib/session-auth";
import { redirect } from "next/navigation";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG } from "@/agent/types";
import { COMPACTION_STATUS_KEY } from "@/lib/compaction";
import { POLLER_STATUS_KEY, getSetting } from "@/lib/settings";
import { PageHeader } from "../_components/PageHeader";
import { ProactiveControls } from "./ProactiveControls";

export const metadata = { title: "Ρυθμίσεις · Νότης admin" };
export const dynamic = "force-dynamic";

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-2 text-sm last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-mono text-xs">{value}</span>
    </div>
  );
}

function EnvBadge({ present }: { present: boolean }) {
  return present ? (
    <span className="rounded-[4px] bg-green-600/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-green-700">
      ορισμένο
    </span>
  ) : (
    <span className="rounded-[4px] bg-destructive/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-destructive">
      λείπει
    </span>
  );
}

export default async function SettingsPage() {
  // Re-assert auth in the page body: the (panel) layout guard does not
  // re-run on an RSC soft-navigation, so a segment request can reach this
  // page without it (enforced by the admin-auth-guard test).
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");
  const [pollerStatus, compactionStatus] = (await Promise.all([
    getSetting(POLLER_STATUS_KEY),
    getSetting(COMPACTION_STATUS_KEY),
  ])) as Array<({ at: string } & Record<string, number | string>) | undefined>;
  const promptsDir = path.join(process.cwd(), "prompts");
  const systemStat = fs.statSync(path.join(promptsDir, "system.md"));
  const contextFiles = fs
    .readdirSync(path.join(promptsDir, "context-pack"))
    .filter((f) => f.endsWith(".md"));

  return (
    <>
      <PageHeader title="Ρυθμίσεις" />

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <div className="grid max-w-3xl gap-4">
          <ProactiveControls />

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Poller</p>
            {pollerStatus ? (
              <div className="mt-2">
                <Row
                  label="τελευταίο tick"
                  value={String(pollerStatus.at).replace("T", " ").slice(0, 19)}
                />
                {Object.entries(pollerStatus)
                  .filter(([k, v]) => k !== "at" && typeof v === "number" && v !== 0)
                  .map(([k, v]) => (
                    <Row key={k} label={k} value={String(v)} />
                  ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">
                Κανένα tick ακόμη — τρέχει {POLLER_INTERVAL_LABEL}, ή χειροκίνητα μέσω POST
                /api/admin/poll.
              </p>
            )}
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Συμπύκνωση μνήμης</p>
            {compactionStatus ? (
              <div className="mt-2">
                <Row
                  label="τελευταία συμπύκνωση"
                  value={String(compactionStatus.at).replace("T", " ").slice(0, 19)}
                />
                {Object.entries(compactionStatus)
                  .filter(([k, v]) => k !== "at" && v !== 0 && v !== "")
                  .map(([k, v]) => (
                    <Row key={k} label={k} value={String(v)} />
                  ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">
                Καμία συμπύκνωση ακόμη — τρέχει μετά από ένα wake, μόλις ο
                αναγνώστης ξεπεράσει τα παράθυρα.
              </p>
            )}
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Μοντέλο</p>
            <div className="mt-2">
              <Row label="model" value={DEFAULT_CONFIG.model} />
              <Row label="effort (proactive)" value={DEFAULT_CONFIG.effort} />
              <Row label="effort (reader message)" value={DEFAULT_CONFIG.reactiveEffort} />
              <Row label="max turns / wake" value={DEFAULT_CONFIG.maxTurns} />
              <Row label="MCP" value={DEFAULT_CONFIG.mcpUrl} />
            </div>
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Prompts</p>
            <div className="mt-2">
              <Row
                label="system.md"
                value={`${(systemStat.size / 1024).toFixed(1)} KB · ${systemStat.mtime.toISOString().slice(0, 16)}`}
              />
              <Row label="context pack" value={`${contextFiles.length} αρχεία`} />
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Τα prompts εκδίδονται με το deploy — δοκίμασε αλλαγές στο Playground (Prompt
              override) πριν τις κάνεις commit.
            </p>
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Περιβάλλον</p>
            <div className="mt-2">
              <Row
                label="ANTHROPIC_API_KEY"
                value={<EnvBadge present={Boolean(process.env.ANTHROPIC_API_KEY)} />}
              />
              <Row
                label="NOTIS_DATABASE_URL"
                value={<EnvBadge present={Boolean(process.env.NOTIS_DATABASE_URL)} />}
              />
              <Row
                label="MAIN_DATABASE_URL"
                value={<EnvBadge present={Boolean(process.env.MAIN_DATABASE_URL)} />}
              />
              <Row
                label="NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN"
                value={<EnvBadge present={Boolean(process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN)} />}
              />
              <Row
                label="NOTIS_ALERT_WEBHOOK_URL"
                value={<EnvBadge present={Boolean(process.env.NOTIS_ALERT_WEBHOOK_URL)} />}
              />
              <Row
                label="NOTIS_ALERT_WEBHOOK_URL_TODO"
                value={<EnvBadge present={Boolean(process.env.NOTIS_ALERT_WEBHOOK_URL_TODO)} />}
              />
            </div>
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Bird / WhatsApp</p>
            <div className="mt-2">
              <Row
                label="BIRD_API_KEY"
                value={<EnvBadge present={Boolean(process.env.BIRD_API_KEY)} />}
              />
              <Row
                label="BIRD_WORKSPACE_ID"
                value={<EnvBadge present={Boolean(process.env.BIRD_WORKSPACE_ID)} />}
              />
              <Row
                label="BIRD_WHATSAPP_CHANNEL_ID"
                value={<EnvBadge present={Boolean(process.env.BIRD_WHATSAPP_CHANNEL_ID)} />}
              />
              <Row
                label="BIRD_SMS_CHANNEL_ID"
                value={<EnvBadge present={Boolean(process.env.BIRD_SMS_CHANNEL_ID)} />}
              />
              <Row
                label="BIRD_WEBHOOK_SECRET"
                value={<EnvBadge present={Boolean(process.env.BIRD_WEBHOOK_SECRET)} />}
              />
              {(
                [
                  "BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_AGENDA",
                  "BIRD_WHATSAPP_TEMPLATE_DEMOS_UPDATE_NEWS",
                  "BIRD_WHATSAPP_TEMPLATE_NOTIS_UPDATE_NEWS",
                  "BIRD_WHATSAPP_TEMPLATE_NOTIS_INTRO_V2",
                  "BIRD_WHATSAPP_TEMPLATE_DEMOS_FOLLOWUP",
                ] as const
              ).map((name) => (
                <Row
                  key={name}
                  label={name}
                  value={<EnvBadge present={Boolean(process.env[name])} />}
                />
              ))}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Ο Νότης έχει ΔΙΚΟ του webhook subscription στο Bird (
              <span className="font-mono">/api/webhooks/bird</span>) με δικό του signing key —
              χωριστό από του κύριου app. Εισερχόμενα εξυπηρετούνται για κάθε χρήστη του
              OpenCouncil με αυτό το κινητό· οι απαντήσεις στέλνονται free-form μέσα στο 24ωρο παράθυρο.
              Χωρίς τα τέσσερα BIRD_* το webhook απορρίπτει events σε production και οι
              αποστολές αποτυγχάνουν με ειδοποίηση.
            </p>
          </section>

          <section className="rounded-lg border bg-background p-4">
            <p className="text-sm font-medium">Σκληροί κανόνες proactive</p>
            <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-muted-foreground">
              <li>Έως 3 αυθόρμητα μηνύματα ανά χρήστη ανά κυλιόμενη εβδομάδα</li>
              <li>
                Ώρες ησυχίας 23:00–09:00 (Αθήνα): οι αποστολές κρατούνται έως τις 09:00
                και φεύγουν με τυχαία καθυστέρηση — ποτέ δεν χάνονται
              </li>
              <li>Νέο deployment ξεκινά με κλειστό διακόπτη — το άνοιγμα είναι η κυκλοφορία</li>
              <li>Cold sends μόνο με εγκεκριμένα templates· free-form μόνο στο 24ωρο παράθυρο</li>
              <li>Οι απαντήσεις σε εισερχόμενα δεν περιορίζονται ποτέ</li>
            </ul>
          </section>

        </div>
      </div>
    </>
  );
}
