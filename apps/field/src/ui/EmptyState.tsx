// Empty / nothing-yet state: plain text (no icons or emoji) and an optional primary action.
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { font, space } from '../theme';
import { Btn } from './components';
import { FadeIn } from './motion';

export function EmptyState({ title, body, actionLabel, onAction, secondaryLabel, onSecondary, style }: {
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <FadeIn style={[{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: space.xxl, paddingVertical: space.xxxl, gap: space.md }, style]}>
      <View accessible accessibilityRole="text" style={{ gap: space.sm }}>
        <Text style={[font.title, { textAlign: 'center' }]}>{title}</Text>
        {body ? <Text style={[font.small, { textAlign: 'center' }]}>{body}</Text> : null}
      </View>
      {actionLabel && onAction ? <View style={{ marginTop: space.sm }}><Btn label={actionLabel} onPress={onAction} compact /></View> : null}
      {secondaryLabel && onSecondary ? <Btn label={secondaryLabel} onPress={onSecondary} secondary compact /> : null}
    </FadeIn>
  );
}
