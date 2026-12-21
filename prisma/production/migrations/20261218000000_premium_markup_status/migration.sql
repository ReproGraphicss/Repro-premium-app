-- AlterTable
ALTER TABLE `PremiumSettings` ADD COLUMN `newProductStatus` VARCHAR(16) NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE `PremiumStyle` ADD COLUMN `markupPercent` DOUBLE NULL;
