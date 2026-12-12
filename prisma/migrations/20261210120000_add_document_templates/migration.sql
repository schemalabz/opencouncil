-- CreateEnum
CREATE TYPE "DocumentLayout" AS ENUM ('plain', 'book');

-- AlterTable
ALTER TABLE "DocumentSendSetting" ADD COLUMN     "maxWaitDays" INTEGER,
ADD COLUMN     "templateId" TEXT;

-- CreateTable
CREATE TABLE "DocumentTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "layout" "DocumentLayout" NOT NULL,
    "blocks" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentTemplate_name_key" ON "DocumentTemplate"("name");

-- CreateIndex
CREATE INDEX "DocumentSendSetting_templateId_idx" ON "DocumentSendSetting"("templateId");

-- AddForeignKey
ALTER TABLE "DocumentSendSetting" ADD CONSTRAINT "DocumentSendSetting_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "DocumentTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
