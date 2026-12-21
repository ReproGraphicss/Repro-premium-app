-- AlterTable
ALTER TABLE "PremiumSettings" ADD COLUMN "newProductStatus" TEXT NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "PremiumStyle" ADD COLUMN "markupPercent" REAL;
