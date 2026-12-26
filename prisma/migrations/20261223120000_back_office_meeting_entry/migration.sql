-- AlterTable
ALTER TABLE "CouncilMeeting" ADD COLUMN     "decisionsTableProtocolNumber" TEXT,
ADD COLUMN     "noOutOfAgendaItems" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Subject" ADD COLUMN     "addedByOffice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "editedById" TEXT,
ADD COLUMN     "noDecision" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "titleSetByOffice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "withdrawnOrNoDecisionSetByOffice" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Decision" ADD COLUMN     "decisionNumberSetByOffice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "enteredById" TEXT,
ADD COLUMN     "enteredByOffice" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "entryPicks" JSONB,
ALTER COLUMN "pdfUrl" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AttendanceEvent" ADD COLUMN     "createdById" TEXT;

-- AddForeignKey
ALTER TABLE "Subject" ADD CONSTRAINT "Subject_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subject" ADD CONSTRAINT "Subject_editedById_fkey" FOREIGN KEY ("editedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Decision" ADD CONSTRAINT "Decision_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceEvent" ADD CONSTRAINT "AttendanceEvent_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

