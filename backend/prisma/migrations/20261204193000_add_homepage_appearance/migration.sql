-- CreateTable
CREATE TABLE "HomepageAppearance" (
    "id" TEXT NOT NULL DEFAULT 'homepage',
    "videoUrl" TEXT,
    "videoPublicId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "HomepageAppearance_pkey" PRIMARY KEY ("id")
);
