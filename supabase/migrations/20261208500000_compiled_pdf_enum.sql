-- =====================================================================
-- D83 (2026-12-08), part 1 of 2: enum value.
--
-- New enum values cannot be used in the transaction that adds them, so this one lives in its own migration
-- ahead of 20261208510000_compiled_pdfs.sql.
--
--   capture_source 'compiled_pdf'  a PDF the server built from photos a field operator chose in the thread
--                                  (one photo per page); recorded by record_compiled_pdf() only
-- =====================================================================

alter type public.capture_source add value if not exists 'compiled_pdf';
