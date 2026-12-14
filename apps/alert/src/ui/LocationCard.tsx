// One location of an SOS (alert screens): time, accuracy, battery, label chip, "Fake location", Open in Maps. The
// first ("Latest") is bigger. Shared by app/sos/[id].tsx and SmsAlertScreen.tsx.
import { Linking, Text, View } from 'react-native';
import type { LocationRow } from '../sos/view';
import { Button, Chip } from './kit';
import { colors, radius, space, typo } from './theme';

export function LocationCard({ row }: { row: LocationRow }) {
  return (
    <View
      style={{
        backgroundColor: colors.card, borderRadius: radius.card, borderWidth: row.latest ? 2 : 1,
        borderColor: row.latest ? colors.text : colors.border, padding: row.latest ? space.lg : space.md, gap: space.sm,
      }}
    >
      {row.latest ? <Text style={typo.label}>Latest</Text> : null}
      <Text style={[row.latest ? typo.cardTitle : typo.bodyStrong, { fontVariant: ['tabular-nums'] }]}>{row.when}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.md, rowGap: space.xs }}>
        {row.accuracy ? <Text style={typo.secondary}>{row.accuracy}</Text> : <Text style={typo.secondary}>Accuracy unknown</Text>}
        {row.battery ? <Text style={typo.secondary}>{row.battery}</Text> : null}
        {row.label ? <Chip label={row.label} /> : null}
        {row.fake ? <Chip label="Fake location" tone="needs" /> : null}
      </View>
      <Button
        label="Open in Maps" variant={row.latest ? 'primary' : 'secondary'} compact={!row.latest}
        onPress={() => void Linking.openURL(row.mapsUrl)}
      />
    </View>
  );
}
