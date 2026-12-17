-- CreateTable
CREATE TABLE "MuxRetirement" (
    "assetId" TEXT NOT NULL,
    "playbackIds" TEXT[],
    "tokenHash" TEXT NOT NULL,

    CONSTRAINT "MuxRetirement_pkey" PRIMARY KEY ("assetId")
);
