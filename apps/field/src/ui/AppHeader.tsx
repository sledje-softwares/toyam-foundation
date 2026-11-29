// App bar for every Stack screen (app/_layout.tsx `header`): white, hairline bottom border, back chevron,
// title 18 semibold. Honours the screen's `title`, `headerTitle` (string or function), `headerLeft`,
// `headerRight` and `headerBackVisible` options.
//   Two-line title (case screen): options={{ headerTitle: () => <HeaderTitle title="INV-2026-000002" subtitle="Claim 3126349032" /> }}
import type { NativeStackHeaderProps } from 'expo-router';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, hairline, size, space, typo } from '../theme';
import { IconButton } from './kit';

/** Title + optional secondary line, for `headerTitle: () => <HeaderTitle … />`. */
export function HeaderTitle({ title, subtitle }: { title: string; subtitle?: string | null }) {
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title} style={{ flexShrink: 1 }}>
      <Text style={[typo.cardTitle, { fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{title}</Text>
      {subtitle ? <Text style={[typo.secondary, { fontSize: 14, lineHeight: 18 }]} numberOfLines={1}>{subtitle}</Text> : null}
    </View>
  );
}

export function AppHeader({ navigation, options, route, back }: NativeStackHeaderProps) {
  const insets = useSafeAreaInsets();
  const title = typeof options.title === 'string' ? options.title : route.name;
  const showBack = !!back && options.headerBackVisible !== false;
  const itemProps = { tintColor: colors.text, canGoBack: !!back };
  const left = options.headerLeft ? options.headerLeft({ ...itemProps, label: back?.title, href: back?.href }) : null;
  const right = options.headerRight ? options.headerRight(itemProps) : null;
  const ht = options.headerTitle;
  const titleNode = typeof ht === 'function'
    ? ht({ children: title, tintColor: colors.text })
    : <HeaderTitle title={typeof ht === 'string' ? ht : title} />;
  return (
    <View
      style={{
        paddingTop: insets.top, backgroundColor: colors.card, borderBottomWidth: hairline, borderBottomColor: colors.border,
      }}
    >
      <View style={{ minHeight: size.header, flexDirection: 'row', alignItems: 'center', paddingLeft: showBack || left ? space.xs : space.gutter, paddingRight: space.xs, gap: space.xs }}>
        {left ?? (showBack ? (
          <IconButton name="back" accessibilityLabel={back?.title ? `Back to ${back.title}` : 'Back'} onPress={() => navigation.goBack()} haptic={false} />
        ) : null)}
        <View style={{ flex: 1, justifyContent: 'center' }}>{titleNode}</View>
        {right}
      </View>
    </View>
  );
}
