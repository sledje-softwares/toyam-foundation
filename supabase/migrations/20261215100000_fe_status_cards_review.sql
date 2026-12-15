-- D85 fix (found on the office web, 2026-12-15): the status was `cards_needed` whenever any card kind had no current
-- photo, so an FE with one card asked again and two photos still waiting for review sat under "Waiting for the field
-- executive" and the reviewer's list did not show the work waiting for them. Now: `cards_review` whenever a current
-- photo (newest not-asked-again photo of a kind) has not been reviewed; `cards_needed` only when nothing waits for the
-- reviewer and some card is still missing or asked again. The FE's screens derive the slots from the photo rows, so
-- they are unaffected. Every other status is unchanged.
create or replace function private.fe_status(p_user_id uuid) returns text
language sql stable security definer set search_path = '' as $$
    select case
        when exists (select 1 from public.fe_signed_copies c join public.fe_agreements a on a.id = c.agreement_id
                      where a.user_id = p_user_id and a.withdrawn_at is null and c.review_decision = 'accepted')
            then 'active'
        when exists (select 1 from public.fe_signed_copies c join public.fe_agreements a on a.id = c.agreement_id
                      where a.user_id = p_user_id and a.withdrawn_at is null
                        and c.finished_at is not null and c.review_decision is null)
            then 'signed_review'
        when exists (select 1 from public.fe_agreements a
                      where a.user_id = p_user_id and a.released_at is not null and a.withdrawn_at is null)
            then 'awaiting_signed_copy'
        when (select k.accepted_kinds from private.fe_card_counts(p_user_id) k) = 3 then 'details_needed'
        when exists (select 1
                       from (select distinct on (p.kind) p.decision
                               from public.fe_id_photos p
                              where p.user_id = p_user_id and p.decision is distinct from 'ask_again'
                              order by p.kind, p.created_at desc, p.id desc) c
                      where c.decision is null)
            then 'cards_review'
        else 'cards_needed'
    end;
$$;
revoke all on function private.fe_status(uuid) from public, anon, authenticated;
