-- =====================================================================
-- D86 (2026-12-10), part 1 of 2: enum value.
--
-- New enum values cannot be used in the transaction that adds them, so this one lives in its own migration
-- ahead of 20261210110000_recordings.sql.
--
--   capture_source 'recording_cut'  one crop of an operator's recording, cut (remuxed, no re-encoding) by the
--                                   pipeline runner 48 h after the latest crop save; recorded by
--                                   record_recording_cut_file() only
--
-- The pipeline job source is not an enum (compiled PDFs have their own job table, compiled_pdf_jobs); recording
-- cuts get their own table public.recording_cut_jobs in part 2 the same way.
-- =====================================================================

alter type public.capture_source add value if not exists 'recording_cut';
