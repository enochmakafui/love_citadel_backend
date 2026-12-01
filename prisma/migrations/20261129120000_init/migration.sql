-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "app";

-- CreateEnum
CREATE TYPE "app"."staff_role" AS ENUM ('PASTOR', 'SECRETARY', 'TREASURER', 'MEDIA_HEAD', 'DEPARTMENT_LEADER', 'SYSTEM_ADMIN');

-- CreateEnum
CREATE TYPE "app"."membership_category" AS ENUM ('FULL_MEMBER', 'NEW_CONVERT', 'INACTIVE');

-- CreateEnum
CREATE TYPE "app"."gender" AS ENUM ('MALE', 'FEMALE');

-- CreateEnum
CREATE TYPE "app"."marital_status" AS ENUM ('SINGLE', 'MARRIED', 'WIDOWED', 'DIVORCED');

-- CreateEnum
CREATE TYPE "app"."finance_entry_kind" AS ENUM ('INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "app"."sermon_platform" AS ENUM ('YOUTUBE', 'FACEBOOK');

-- CreateEnum
CREATE TYPE "app"."audit_action" AS ENUM ('SIGNED_IN', 'USER_CREATED', 'USER_ROLE_CHANGED', 'USER_ACTIVATED', 'USER_DEACTIVATED', 'PASSWORD_SET', 'MEMBER_REGISTERED', 'MEMBER_UPDATED', 'DEPARTMENT_CREATED', 'DEPARTMENT_UPDATED', 'ATTENDANCE_RECORDED', 'ATTENDANCE_CORRECTED');

-- CreateTable
CREATE TABLE "app"."users" (
    "id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "app"."staff_role" NOT NULL,
    "extra_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "password_hash" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "member_id" UUID,
    "last_sign_in_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."password_setup_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_setup_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."audit_log_entries" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "action" "app"."audit_action" NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."members" (
    "id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "gender" "app"."gender" NOT NULL,
    "date_of_birth" DATE,
    "phone" TEXT,
    "email" TEXT,
    "address" TEXT,
    "occupation" TEXT,
    "marital_status" "app"."marital_status",
    "date_joined" DATE NOT NULL,
    "emergency_contact_name" TEXT,
    "emergency_contact_phone" TEXT,
    "category" "app"."membership_category" NOT NULL DEFAULT 'NEW_CONVERT',
    "photo_url" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."departments" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "leader_member_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."member_departments" (
    "member_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,

    CONSTRAINT "member_departments_pkey" PRIMARY KEY ("member_id","department_id")
);

-- CreateTable
CREATE TABLE "app"."member_history_entries" (
    "id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "changed_by_id" UUID NOT NULL,
    "changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_history_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."attendance_records" (
    "id" UUID NOT NULL,
    "service_name" TEXT NOT NULL,
    "service_date" DATE NOT NULL,
    "total" INTEGER NOT NULL,
    "first_time_visitors" INTEGER NOT NULL,
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "corrected_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."attendance_corrections" (
    "id" UUID NOT NULL,
    "attendance_record_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "previous_figures" JSONB NOT NULL,
    "corrected_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."finance_categories" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "app"."finance_entry_kind" NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "finance_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."finance_entries" (
    "id" UUID NOT NULL,
    "kind" "app"."finance_entry_kind" NOT NULL,
    "category_id" UUID NOT NULL,
    "amount_pesewas" INTEGER NOT NULL,
    "entry_date" DATE NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "receipt_url" TEXT,
    "reverses_entry_id" UUID,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finance_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."events" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "start_time" TEXT,
    "end_time" TEXT,
    "venue" TEXT NOT NULL,
    "image_url" TEXT,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."announcements" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "image_url" TEXT,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."sermons" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "preacher" TEXT,
    "preached_on" DATE NOT NULL,
    "platform" "app"."sermon_platform" NOT NULL,
    "url" TEXT NOT NULL,
    "is_livestream" BOOLEAN NOT NULL DEFAULT false,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sermons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."gallery_photos" (
    "id" UUID NOT NULL,
    "image_url" TEXT NOT NULL,
    "thumbnail_url" TEXT,
    "caption" TEXT,
    "album" TEXT,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gallery_photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."prayer_requests" (
    "id" UUID NOT NULL,
    "name" TEXT,
    "contact" TEXT,
    "request" TEXT NOT NULL,
    "is_anonymous" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "prayer_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app"."contact_messages" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "app"."users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_member_id_key" ON "app"."users"("member_id");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "app"."sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "password_setup_tokens_token_hash_key" ON "app"."password_setup_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_setup_tokens_user_id_idx" ON "app"."password_setup_tokens"("user_id");

-- CreateIndex
CREATE INDEX "audit_log_entries_created_at_idx" ON "app"."audit_log_entries"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_entries_entity_type_entity_id_idx" ON "app"."audit_log_entries"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "members_full_name_idx" ON "app"."members"("full_name");

-- CreateIndex
CREATE INDEX "members_category_idx" ON "app"."members"("category");

-- CreateIndex
CREATE UNIQUE INDEX "departments_name_key" ON "app"."departments"("name");

-- CreateIndex
CREATE INDEX "departments_leader_member_id_idx" ON "app"."departments"("leader_member_id");

-- CreateIndex
CREATE INDEX "member_departments_department_id_idx" ON "app"."member_departments"("department_id");

-- CreateIndex
CREATE INDEX "member_history_entries_member_id_changed_at_idx" ON "app"."member_history_entries"("member_id", "changed_at");

-- CreateIndex
CREATE INDEX "attendance_records_service_date_idx" ON "app"."attendance_records"("service_date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_records_service_name_service_date_key" ON "app"."attendance_records"("service_name", "service_date");

-- CreateIndex
CREATE INDEX "attendance_corrections_attendance_record_id_idx" ON "app"."attendance_corrections"("attendance_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_categories_kind_name_key" ON "app"."finance_categories"("kind", "name");

-- CreateIndex
CREATE UNIQUE INDEX "finance_entries_reverses_entry_id_key" ON "app"."finance_entries"("reverses_entry_id");

-- CreateIndex
CREATE INDEX "finance_entries_entry_date_idx" ON "app"."finance_entries"("entry_date");

-- CreateIndex
CREATE INDEX "events_is_published_start_date_idx" ON "app"."events"("is_published", "start_date");

-- CreateIndex
CREATE INDEX "announcements_is_public_published_at_idx" ON "app"."announcements"("is_public", "published_at");

-- CreateIndex
CREATE INDEX "sermons_is_published_preached_on_idx" ON "app"."sermons"("is_published", "preached_on");

-- CreateIndex
CREATE INDEX "gallery_photos_is_published_created_at_idx" ON "app"."gallery_photos"("is_published", "created_at");

-- CreateIndex
CREATE INDEX "prayer_requests_created_at_idx" ON "app"."prayer_requests"("created_at");

-- CreateIndex
CREATE INDEX "contact_messages_created_at_idx" ON "app"."contact_messages"("created_at");

-- AddForeignKey
ALTER TABLE "app"."users" ADD CONSTRAINT "users_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "app"."members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."password_setup_tokens" ADD CONSTRAINT "password_setup_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."audit_log_entries" ADD CONSTRAINT "audit_log_entries_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."departments" ADD CONSTRAINT "departments_leader_member_id_fkey" FOREIGN KEY ("leader_member_id") REFERENCES "app"."members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."member_departments" ADD CONSTRAINT "member_departments_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "app"."members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."member_departments" ADD CONSTRAINT "member_departments_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "app"."departments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."member_history_entries" ADD CONSTRAINT "member_history_entries_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "app"."members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."member_history_entries" ADD CONSTRAINT "member_history_entries_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."attendance_records" ADD CONSTRAINT "attendance_records_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."attendance_corrections" ADD CONSTRAINT "attendance_corrections_attendance_record_id_fkey" FOREIGN KEY ("attendance_record_id") REFERENCES "app"."attendance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."attendance_corrections" ADD CONSTRAINT "attendance_corrections_corrected_by_id_fkey" FOREIGN KEY ("corrected_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."finance_entries" ADD CONSTRAINT "finance_entries_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "app"."finance_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."finance_entries" ADD CONSTRAINT "finance_entries_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "app"."finance_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."finance_entries" ADD CONSTRAINT "finance_entries_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."events" ADD CONSTRAINT "events_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."announcements" ADD CONSTRAINT "announcements_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app"."gallery_photos" ADD CONSTRAINT "gallery_photos_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "app"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written rules Prisma cannot express. Each one has a test in
-- test/database-constraints.test.ts.
-- ---------------------------------------------------------------------------

-- Attendance is a head count: first-time visitors are part of the total.
ALTER TABLE "app"."attendance_records"
  ADD CONSTRAINT "attendance_records_counts_check"
  CHECK ("total" >= 0 AND "first_time_visitors" >= 0 AND "first_time_visitors" <= "total");

-- Money is a positive whole number of pesewas; a correction is a reversal entry.
ALTER TABLE "app"."finance_entries"
  ADD CONSTRAINT "finance_entries_amount_check" CHECK ("amount_pesewas" > 0);

-- The audit log and the finance ledger are append-only: corrections are new
-- rows, so nothing can be quietly edited or erased (PRD 5.6, 8.2).
CREATE FUNCTION "app"."refuse_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be changed or deleted', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER "audit_log_entries_append_only"
  BEFORE UPDATE OR DELETE ON "app"."audit_log_entries"
  FOR EACH ROW EXECUTE FUNCTION "app"."refuse_change"();

CREATE TRIGGER "finance_entries_append_only"
  BEFORE UPDATE OR DELETE ON "app"."finance_entries"
  FOR EACH ROW EXECUTE FUNCTION "app"."refuse_change"();
