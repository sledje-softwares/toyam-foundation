# A. Location line on every file (D79)

User decision 2026-12-08. One line under a file's AI description, wherever that description is shown:

```
26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32
```

latitude, longitude (4 decimals) · place name · capture time (IST, `dd Mon yyyy, HH:mm`).

## Who reads it, where, at what size

| Reader | Moment | Where | Size / form |
|---|---|---|---|
| Field operator, outdoors on a Galaxy F12, one hand, often in bright sun | Checking that a photo he just sent (or picked from the gallery) is the right one before he leaves the spot | Field file info: under the photo in the full-screen viewer (dark) and in the file sheet for PDFs / video (light) | 15 dp, muted colour, wraps over two lines if needed, small ring marker; selectable. Shown before upload too (from the outbox file) |
| Office employee at a desk, 1440 px, filling the report | Checking that a spot photo was taken at the spot and on the day of the visit, or matching an insurer photo to the claimed place | Web evidence viewer / lightbox (case evidence board, thread attachments, report panel: one shared viewer), in the "AI description" block or, with no description yet, in its own "Location" block | 14 px (`text-sm`), pin icon, coordinates link to Google Maps in a new tab (only when clicked); "No location" muted, no link |

What the reader decides from it: "was this taken where and when the operator says". The line therefore shows only facts the file or the phone actually recorded. It never shows a guess.

## Rules

- **Camera photos**: the phone's fix at the shutter (`evidence.latitude / longitude`, as before) and the shutter time (`capture_time_source = 'shutter'`).
- **Gallery / shared files**: GPS and DateTimeOriginal from the file's own EXIF (the picker's EXIF, otherwise the first 128 KB of the file). The phone's current position is **never** used, because it would mislead. No GPS gives "No location"; the time is shown only when it came from EXIF (`capture_time_source = 'exif'`, not `file` / `received`). D18 still applies: the file is not marked.
- **Insurer mail attachments**: the line is shown only when the file's EXIF has GPS (read by the intake function and copied at evidence insert). Without GPS there is no line at all.
- **Place name**: reverse-geocoded **on the phone** (expo-location `reverseGeocodeAsync`, Android Geocoder, free, no paid API) as locality + city. The phone tries once while the shot or pick is prepared (2.5 s), caching per ~110 m. If that misses (offline), the outbox retries before posting (8 s, at most 3 tries) and then sends the coordinates only. Stored once in `evidence.capture_place` and immutable.
- **Older APKs and older rows**: the column is null and the line shows coordinates + time (camera) or "No location" (picked files, whose time source is unknown).
- **Videos**: no GPS (not read from video containers); time = the video's own creation time (`media_info.recorded_at`) when known.
- **Notes**: no line.

## Copies keep the location

The 512 / 1024 px copies the phone makes (D73) now carry a small EXIF block: GPS, DateTimeOriginal + OffsetTimeOriginal (IST) when the time is known, and Orientation = 1, because the pixels are already upright and a viewer must not rotate them again. The block is written before the copy is hashed, so the copy's SHA-256 covers it. Writer: `supabase/functions/_shared/location/exif-write.ts`, hand-written with no npm package. D76 still strips EXIF from originals before they go to the model.

## Android 10+

Android hides the GPS in a gallery photo's EXIF from apps without `ACCESS_MEDIA_LOCATION`. The app now declares it (`app.json`) and asks once per run before the gallery opens (`PermissionsAndroid`). The Android photo picker may still redact location whatever the permission. **This must be checked on a real phone**: pick a geotagged gallery photo and share one from the gallery and from WhatsApp (WhatsApp strips EXIF, so "No location" is expected there).

## Code

- Rules and format: `supabase/functions/_shared/location/line.ts` (shared by web and field; tests `services/intake/test/location.test.ts`).
- EXIF read / write: `_shared/location/exif.ts`, `_shared/location/exif-write.ts`.
- Field: `src/capture/place.ts` (+ `placeNative.ts`), `prepare.ts`, `copies.ts`, outbox `fillPlaces`, `src/ui/thread/LocationLine.tsx`; tests `src/capture/place.test.ts`.
- Web: `lib/location.ts`, `components/evidence/location-line.tsx`, evidence viewer; tests `components/evidence/location-line.test.tsx`.
- Database: `20261208100000_capture_place.sql`, pgTAP `59_capture_place.test.sql`.
