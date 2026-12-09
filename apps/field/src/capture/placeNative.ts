// D79 native pieces (untested here; logic in ./place.ts): the phone geocoder, the EXIF head of a file, and the
// Android 10+ permission that lets the app read the GPS of gallery photos.
import { File } from 'expo-file-system';
import * as Location from 'expo-location';
import { PermissionsAndroid, Platform } from 'react-native';
import { EXIF_HEAD_BYTES, readJpegExifLocation, type ExifLocation } from '../../../../supabase/functions/_shared/location/exif.ts';
import { makePlaceLookup } from './place';

/** Place name for coordinates (Android Geocoder, free; needs the network). Null when it has no answer in 8 s. */
export const lookupPlace = makePlaceLookup((c) => Location.reverseGeocodeAsync(c), 8000);

/** A quicker try while a shot or pick is prepared: the outbox tries again before upload when this one misses. */
export const lookupPlaceQuick = makePlaceLookup((c) => Location.reverseGeocodeAsync(c), 2500);

/** GPS and date from the first 128 KB of a JPEG in the app cache or sandbox; null when it cannot be read. */
export async function readFileExif(uri: string, mime: string): Promise<ExifLocation | null> {
  if (!['image' + '/jpeg', 'image' + '/jpg'].includes(mime.toLowerCase())) return null;
  try {
    const h = new File(uri).open();
    try {
      return readJpegExifLocation(await h.readBytes(EXIF_HEAD_BYTES));
    } finally {
      h.close();
    }
  } catch {
    return null;
  }
}

let asked = false;

/**
 * Android 10+ hides the location in the EXIF of gallery photos from apps without ACCESS_MEDIA_LOCATION. Asked once
 * per run before the gallery opens; a refusal only means picked photos show "No location".
 */
export async function ensureMediaLocationPermission(): Promise<void> {
  if (asked || Platform.OS !== 'android' || Number(Platform.Version) < 29) return;
  asked = true;
  try {
    const p = PermissionsAndroid.PERMISSIONS.ACCESS_MEDIA_LOCATION;
    if (p && !(await PermissionsAndroid.check(p))) await PermissionsAndroid.request(p);
  } catch {
    // not available on this phone: picked photos go without their location
  }
}
