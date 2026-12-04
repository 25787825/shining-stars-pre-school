-- ==========================================================================
-- Shining Stars Pre School & Academy — Non-Destructive Admissions Migration
-- Project Ref: ctrdlxdipgynkptvwhdu
-- Run this in Supabase Dashboard -> SQL Editor.
-- SAFE FOR EXISTING DATA: Uses ONLY ALTER TABLE ... ADD COLUMN IF NOT EXISTS.
-- Never drops, recreates, or deletes any existing admission records.
-- ==========================================================================

alter table public.admissions_applications add column if not exists gender text;
alter table public.admissions_applications add column if not exists blood_group text;
alter table public.admissions_applications add column if not exists admission_year text;
alter table public.admissions_applications add column if not exists special_needs text;
alter table public.admissions_applications add column if not exists father_name text;
alter table public.admissions_applications add column if not exists father_occupation text;
alter table public.admissions_applications add column if not exists mother_name text;
alter table public.admissions_applications add column if not exists emergency_contact text;
alter table public.admissions_applications add column if not exists home_address text;
alter table public.admissions_applications add column if not exists medical_condition text;
alter table public.admissions_applications add column if not exists referral_source text;
alter table public.admissions_applications add column if not exists child_age text;
alter table public.admissions_applications add column if not exists whatsapp_number text;
alter table public.admissions_applications add column if not exists uploaded_documents text;
alter table public.admissions_applications add column if not exists email_delivery_status text;
alter table public.admissions_applications add column if not exists whatsapp_delivery_status text;
alter table public.admissions_applications add column if not exists submission_fingerprint text;

create index if not exists idx_admissions_fingerprint_created_at
  on public.admissions_applications (submission_fingerprint, created_at desc);

notify pgrst, 'reload schema';

-- Verification query (uncomment to confirm all existing rows remain intact):
-- select count(*) as total_applications, min(created_at) as oldest_record, max(created_at) as newest_record
-- from public.admissions_applications;
