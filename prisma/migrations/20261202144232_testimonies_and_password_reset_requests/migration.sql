-- CreateEnum
CREATE TYPE "app"."testimony_status" AS ENUM ('PENDING', 'PUBLISHED', 'HIDDEN');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "app"."audit_action" ADD VALUE 'PASSWORD_RESET_REQUESTED';
ALTER TYPE "app"."audit_action" ADD VALUE 'TESTIMONY_PUBLISHED';
ALTER TYPE "app"."audit_action" ADD VALUE 'TESTIMONY_HIDDEN';

-- AlterTable
ALTER TABLE "app"."users" ADD COLUMN     "password_reset_requested_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "app"."testimonies" (
    "id" UUID NOT NULL,
    "name" TEXT,
    "contact" TEXT,
    "message" TEXT NOT NULL,
    "is_anonymous" BOOLEAN NOT NULL,
    "status" "app"."testimony_status" NOT NULL DEFAULT 'PENDING',
    "published_at" TIMESTAMPTZ(3),
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "testimonies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "testimonies_status_created_at_idx" ON "app"."testimonies"("status", "created_at");

-- AddForeignKey
ALTER TABLE "app"."testimonies" ADD CONSTRAINT "testimonies_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "app"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
