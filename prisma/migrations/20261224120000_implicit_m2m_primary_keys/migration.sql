-- Prisma 6 gives the join table of an implicit many-to-many relation a
-- primary key instead of a unique index. The columns and the rows do not
-- change: the unique index already rejected duplicate pairs.

-- AlterTable
ALTER TABLE "_NotificationLocation" ADD CONSTRAINT "_NotificationLocation_AB_pkey" PRIMARY KEY ("A", "B");

-- DropIndex
DROP INDEX "_NotificationLocation_AB_unique";

-- AlterTable
ALTER TABLE "_NotificationTopic" ADD CONSTRAINT "_NotificationTopic_AB_pkey" PRIMARY KEY ("A", "B");

-- DropIndex
DROP INDEX "_NotificationTopic_AB_unique";

-- AlterTable
ALTER TABLE "_NotificationBody" ADD CONSTRAINT "_NotificationBody_AB_pkey" PRIMARY KEY ("A", "B");

-- DropIndex
DROP INDEX "_NotificationBody_AB_unique";
