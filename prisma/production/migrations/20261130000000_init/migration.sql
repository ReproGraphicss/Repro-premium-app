-- CreateTable
CREATE TABLE `Session` (
    `id` VARCHAR(255) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `state` VARCHAR(255) NOT NULL,
    `isOnline` BOOLEAN NOT NULL DEFAULT false,
    `scope` TEXT NULL,
    `expires` DATETIME(3) NULL,
    `accessToken` TEXT NOT NULL,
    `userId` BIGINT NULL,
    `firstName` VARCHAR(255) NULL,
    `lastName` VARCHAR(255) NULL,
    `email` VARCHAR(255) NULL,
    `accountOwner` BOOLEAN NOT NULL DEFAULT false,
    `locale` VARCHAR(50) NULL,
    `collaborator` BOOLEAN NULL DEFAULT false,
    `emailVerified` BOOLEAN NULL DEFAULT false,
    `refreshToken` TEXT NULL,
    `refreshTokenExpires` DATETIME(3) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PremiumSettings` (
    `shop` VARCHAR(255) NOT NULL,
    `encryptedToken` TEXT NULL,
    `pricingRule` VARCHAR(20) NOT NULL DEFAULT 'markup',
    `pricingPercent` DOUBLE NOT NULL DEFAULT 40,
    `locationId` VARCHAR(255) NULL,
    `templateSuffix` VARCHAR(255) NULL,

    PRIMARY KEY (`shop`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PremiumStyle` (
    `id` VARCHAR(30) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `style` VARCHAR(50) NOT NULL,
    `title` TEXT NULL,
    `brand` VARCHAR(255) NULL,
    `category` VARCHAR(255) NULL,
    `rawJson` LONGTEXT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    `lastError` TEXT NULL,
    `shopifyProductId` VARCHAR(255) NULL,
    `importedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PremiumStyle_shop_style_key`(`shop`, `style`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PremiumVariant` (
    `id` VARCHAR(30) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `sku` VARCHAR(100) NOT NULL,
    `style` VARCHAR(50) NOT NULL,
    `colour` VARCHAR(255) NOT NULL,
    `size` VARCHAR(50) NOT NULL,
    `cost` VARCHAR(20) NOT NULL,
    `stock` INTEGER NOT NULL DEFAULT 0,
    `removed` BOOLEAN NOT NULL DEFAULT false,
    `shopifyVariantId` VARCHAR(255) NULL,
    `inventoryItemId` VARCHAR(255) NULL,

    INDEX `PremiumVariant_shop_style_idx`(`shop`, `style`),
    UNIQUE INDEX `PremiumVariant_shop_sku_key`(`shop`, `sku`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PremiumWatermark` (
    `shop` VARCHAR(255) NOT NULL,
    `feed` VARCHAR(30) NOT NULL,
    `asOf` VARCHAR(100) NULL,
    `lastSuccessAt` DATETIME(3) NULL,
    `lastError` TEXT NULL,

    PRIMARY KEY (`shop`, `feed`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PremiumSyncLog` (
    `id` VARCHAR(30) NOT NULL,
    `shop` VARCHAR(255) NOT NULL,
    `job` VARCHAR(30) NOT NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,
    `checked` INTEGER NOT NULL DEFAULT 0,
    `updated` INTEGER NOT NULL DEFAULT 0,
    `failed` INTEGER NOT NULL DEFAULT 0,
    `message` TEXT NULL,

    INDEX `PremiumSyncLog_shop_startedAt_idx`(`shop`, `startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

