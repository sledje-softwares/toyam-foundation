// Case screen bottom bar, Checklist tab (docs/16): "Take photos" (camera, no category) and "Mark task done". Exactly one
// is the strong button: Take photos while required items are left, Mark task done once nothing required is left.
import { Text, View } from 'react-native';
import { colors, hairline, space, typo } from '../../theme';
import { BottomBar, Button } from '../kit';

export function CaseBottomBar({ canCapture, note, onTakePhotos, showDone, donePrimary, completing, online, onDone }: {
  /** an open task to capture for (else `note` says why not) */
  canCapture: boolean;
  note: string | null;
  onTakePhotos: () => void;
  showDone: boolean;
  /** nothing required left: Mark task done is the strong button */
  donePrimary: boolean;
  completing: boolean;
  online: boolean;
  onDone: () => void;
}) {
  if (!canCapture && !showDone) {
    return note ? (
      <View style={{ borderTopWidth: hairline, borderTopColor: colors.border, backgroundColor: colors.card, padding: space.lg }}>
        <Text style={typo.secondary}>{note}</Text>
      </View>
    ) : null;
  }
  const doneStrong = donePrimary || !canCapture;
  return (
    // the screen's safe area already pads the bottom
    <BottomBar safeArea={false}>
      {canCapture ? (
        <Button
          label="Take photos" icon="camera" variant={doneStrong && showDone ? 'secondary' : 'primary'} haptic="light"
          onPress={onTakePhotos} accessibilityHint="Opens the camera"
        />
      ) : null}
      {showDone ? (
        <Button
          label={completing ? 'Marking done…' : 'Mark task done'} icon="check" variant={doneStrong ? 'primary' : 'secondary'}
          busy={completing} haptic="light" onPress={onDone} accessibilityHint={online ? 'Asks first' : 'Needs a connection'}
        />
      ) : null}
    </BottomBar>
  );
}
