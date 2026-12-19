-- =====================================================================
-- D93 (2026-12-19), part 1 of 2: enum types for accounting (spec docs/27-accounting.md).
--
-- Kept in their own migration ahead of 20261219100000_accounting.sql, as every new enum is (conventions).
--
--   fe_payment_method      how money moved (used by FE payments and insurer receipts alike)
--   fe_payment_status      state of a payment to an FE: awaiting_fe -> confirmed | disputed; disputed -> awaiting_fe
--                          (reopen) | void; awaiting_fe -> void. A confirmed payment is final.
--   fe_payment_event_kind  append-only log of a payment (fe_payment_events)
--
-- Notification kinds are free text (public.notifications.kind, see 20261114200000_intake_retry_enums.sql), so the
-- new kind 'fe_payment_disputed' needs no enum value.
-- =====================================================================

create type public.fe_payment_method as enum ('upi', 'neft', 'imps', 'rtgs', 'bank_transfer', 'cheque', 'cash', 'other');
create type public.fe_payment_status as enum ('awaiting_fe', 'confirmed', 'disputed', 'void');
create type public.fe_payment_event_kind as enum (
    'recorded', 'received', 'not_received', 'wrong_amount', 'reopened', 'voided', 'office_note');
