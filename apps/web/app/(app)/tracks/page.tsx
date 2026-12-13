import { requireRole, STAFF_ROLES } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, ErrorState, InlineAlert, PageHeader } from "@/components/ui";
import { istDate, parseTracksQuery, personStatus, sortPeople } from "@/lib/location-trail";
import { loadTrail, loadTrailPeople } from "@/lib/location-trail-load";
import { TracksView, type PickerPerson } from "@/components/tracks/tracks-view";

export const metadata = { title: "FE tracks" };

// D89: where an FE was while on duty. Orchestrator / admin see every FE; an office employee sees an FE's points only
// while that FE held a task on one of their cases (RLS on location_points). docs/25-fe-location-trail.md
export default async function TracksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole(STAFF_ROLES);
  const now = new Date();
  const query = parseTracksQuery(await searchParams, now);
  const supabase = await createClient();

  const loaded = await loadTrailPeople(supabase);
  if (loaded === "error") return <ErrorState what="FE tracks" />;
  if (loaded === "missing") {
    return (
      <>
        <PageHeader title="FE tracks" />
        <InlineAlert tone="info" title="Not switched on yet">
          FE locations are not stored on this server yet. They appear here once the update is installed.
        </InlineAlert>
      </>
    );
  }
  const people: PickerPerson[] = sortPeople(loaded).map((p) => ({
    profile_id: p.profile_id,
    full_name: p.full_name,
    region: p.region,
    on_duty: p.on_duty,
    status: personStatus(p, now),
  }));

  // An FE asked for by the URL (a task's "Route during this task") may have no point the user can see yet: still
  // show them, with their name from profiles (staff read profiles; the points stay under RLS).
  let selected = (query.fe ? people.find((p) => p.profile_id === query.fe) : people[0]) ?? null;
  if (!selected && query.fe) {
    const { data } = await supabase.from("profiles").select("id, full_name, region, role").eq("id", query.fe).maybeSingle();
    if (data?.role === "field") {
      selected = { profile_id: data.id, full_name: data.full_name, region: data.region, on_duty: false, status: "No location you can see" };
      people.push(selected);
    }
  }

  if (!selected) {
    return (
      <>
        <PageHeader title="FE tracks" />
        <EmptyState
          title="No FE route to show"
          description={
            me.role === "office"
              ? "You can see an FE's route only while they hold a task on one of your cases."
              : "No FE has shared a location yet. Locations appear once an FE starts duty in the field app."
          }
        />
      </>
    );
  }

  const points = await loadTrail(supabase, selected.profile_id, query.range);
  return (
    <TracksView
      people={people}
      selected={selected}
      query={query}
      today={istDate(now)}
      nowIso={now.toISOString()}
      points={points === "missing" ? "error" : points}
    />
  );
}
