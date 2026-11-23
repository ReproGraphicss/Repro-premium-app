-- CreateTable
CREATE TABLE "PremiumSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "encryptedToken" TEXT,
    "pricingRule" TEXT NOT NULL DEFAULT 'markup',
    "pricingPercent" REAL NOT NULL DEFAULT 40,
    "locationId" TEXT,
    "templateSuffix" TEXT
);

-- CreateTable
CREATE TABLE "PremiumStyle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "style" TEXT NOT NULL,
    "title" TEXT,
    "brand" TEXT,
    "category" TEXT,
    "rawJson" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "lastError" TEXT,
    "shopifyProductId" TEXT,
    "importedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PremiumVariant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "style" TEXT NOT NULL,
    "colour" TEXT NOT NULL,
    "size" TEXT NOT NULL,
    "cost" TEXT NOT NULL,
    "stock" INTEGER NOT NULL DEFAULT 0,
    "removed" BOOLEAN NOT NULL DEFAULT false,
    "shopifyVariantId" TEXT,
    "inventoryItemId" TEXT
);

-- CreateTable
CREATE TABLE "PremiumWatermark" (
    "shop" TEXT NOT NULL,
    "feed" TEXT NOT NULL,
    "asOf" TEXT,
    "lastSuccessAt" DATETIME,
    "lastError" TEXT,

    PRIMARY KEY ("shop", "feed")
);

-- CreateTable
CREATE TABLE "PremiumSyncLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "job" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "checked" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT
);

-- CreateIndex
CREATE UNIQUE INDEX "PremiumStyle_shop_style_key" ON "PremiumStyle"("shop", "style");

-- CreateIndex
CREATE INDEX "PremiumVariant_shop_style_idx" ON "PremiumVariant"("shop", "style");

-- CreateIndex
CREATE UNIQUE INDEX "PremiumVariant_shop_sku_key" ON "PremiumVariant"("shop", "sku");
