-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "app"."audit_action" ADD VALUE 'CHECK_IN_OPENED';
ALTER TYPE "app"."audit_action" ADD VALUE 'CHECK_IN_CLOSED';

-- CreateTable
CREATE TABLE "app"."check_in_sessions" (
    "id" UUID NOT NULL,
    "service_name" TEXT NOT NULL,
    "service_date" DATE NOT NULL,
    "closes_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "opened_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "check_in_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."check_ins" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "is_first_time_visitor" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "check_ins_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "check_in_sessions_service_name_service_date_key" ON "app"."check_in_sessions"("service_name", "service_date");

-- CreateIndex
CREATE UNIQUE INDEX "check_ins_session_id_phone_key" ON "app"."check_ins"("session_id", "phone");

-- AddForeignKey
ALTER TABLE "app"."check_in_sessions" ADD CONSTRAINT "check_in_sessions_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."check_ins" ADD CONSTRAINT "check_ins_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "app"."check_in_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
