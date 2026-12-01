-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "app"."audit_action" ADD VALUE 'MEMBERS_IMPORTED';
ALTER TYPE "app"."audit_action" ADD VALUE 'EVENT_CREATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'EVENT_UPDATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'EVENT_DELETED';
ALTER TYPE "app"."audit_action" ADD VALUE 'ANNOUNCEMENT_CREATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'ANNOUNCEMENT_UPDATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'ANNOUNCEMENT_DELETED';
ALTER TYPE "app"."audit_action" ADD VALUE 'FINANCE_ENTRY_RECORDED';
ALTER TYPE "app"."audit_action" ADD VALUE 'FINANCE_ENTRY_REVERSED';
ALTER TYPE "app"."audit_action" ADD VALUE 'SERMON_CREATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'SERMON_UPDATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'SERMON_DELETED';
ALTER TYPE "app"."audit_action" ADD VALUE 'GALLERY_PHOTO_UPLOADED';
ALTER TYPE "app"."audit_action" ADD VALUE 'GALLERY_PHOTO_UPDATED';
ALTER TYPE "app"."audit_action" ADD VALUE 'GALLERY_PHOTO_DELETED';
ALTER TYPE "app"."audit_action" ADD VALUE 'PRAYER_REQUEST_MARKED_READ';

-- AlterTable
ALTER TABLE "app"."sessions" ADD COLUMN     "refresh_token_hash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refresh_token_hash_key" ON "app"."sessions"("refresh_token_hash");

