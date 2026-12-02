-- AlterEnum
ALTER TYPE "app"."audit_action" ADD VALUE 'PASSWORD_RESET_BY_ADMIN';

-- AlterTable
ALTER TABLE "app"."users" ADD COLUMN     "must_change_password" BOOLEAN NOT NULL DEFAULT false;
