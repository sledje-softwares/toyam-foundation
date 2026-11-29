// Empty / nothing-yet state: an icon in a circle, a title, one line, an optional action.
//   <EmptyState icon="check" title="No open cases" body="New work from the office shows up here." />
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors, space, typo } from '../theme';
import { Icon, type IconName } from './Icon';
import { Button } from './kit';
import { FadeIn } from './motion';

export function EmptyState({ title, body, icon, actionLabel, onAction, actionVariant = 'secondary', secondaryLabel, onSecondary, style }: {
  title: string;
  /** one line under the title */
  body?: string;
  /** drawn in a 64 dp grey circle above the title */
  icon?: IconName;
  actionLabel?: string;
  onAction?: () => void;
  /** 'primary' when the action is the whole point of the screen (e.g. "Allow camera"); still compact, never stretched */
  actionVariant?: 'primary' | 'secondary';
  secondaryLabel?: string;
  onSecondary?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <FadeIn style={[{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: space.xxl, paddingVertical: space.xxxl, gap: space.lg }, style]}>
      {icon ? (
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={icon} size={28} color={colors.text2} />
        </View>
      ) : null}
      <View accessible accessibilityRole="text" style={{ gap: space.xs, alignItems: 'center' }}>
        <Text style={[typo.cardTitle, { textAlign: 'center' }]}>{title}</Text>
        {body ? <Text style={[typo.secondary, { textAlign: 'center' }]}>{body}</Text> : null}
      </View>
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant={actionVariant} compact style={{ alignSelf: 'center' }} /> : null}
      {secondaryLabel && onSecondary ? <Button label={secondaryLabel} onPress={onSecondary} variant="quiet" style={{ alignSelf: 'center' }} /> : null}
    </FadeIn>
  );
}
