// D79: the location line under a file's description: "26.8467, 80.9462 · Hazratganj, Lucknow · 07 Dec 2026, 14:32".
// The text comes from locationLine() (supabase/functions/_shared/location/line.ts); this only lays it out: a small
// ring as a place marker, 15 dp text that wraps (readable outdoors, one hand), selectable so it can be copied.
import { Text, View } from 'react-native';

export function LocationLine({ text, color }: { text: string; color: string }) {
  return (
    <View
      testID="location-line"
      accessible
      accessibilityLabel={`Location: ${text}`}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8 }}
    >
      <View style={{ width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: color, marginTop: 5 }} />
      <Text selectable style={{ flex: 1, fontSize: 15, lineHeight: 21, color }}>{text}</Text>
    </View>
  );
}
