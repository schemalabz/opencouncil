-- AlterTable
ALTER TABLE "AdministrativeBody" ADD COLUMN     "secretaryName" TEXT;

-- The minutes of each body end with the signature block (#1050). The minutes of the
-- code get the block in MINUTES_TEMPLATE. A stored template of minutes is a row, so it
-- gets the block here: a template that a minutes send carries, or that holds the
-- subjects of a meeting. A template that a transcript send carries stays as it is: the
-- block prints the stored name of the secretary, and the transcript has other readers
-- (`transcript.export`). A superadmin can remove the block from a template later.
UPDATE "DocumentTemplate"
SET "blocks" = "blocks" || '[{"type": "signatures"}]'::jsonb
WHERE NOT "blocks" @> '[{"type": "signatures"}]'::jsonb
  AND (
    "blocks" @> '[{"type": "subjects"}]'::jsonb
    OR "id" IN (SELECT "templateId" FROM "DocumentSendSetting" WHERE "kind" = 'minutes' AND "templateId" IS NOT NULL)
  )
  AND "id" NOT IN (SELECT "templateId" FROM "DocumentSendSetting" WHERE "kind" = 'transcript' AND "templateId" IS NOT NULL);
