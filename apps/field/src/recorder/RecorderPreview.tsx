// Live picture of the running video recording (native view of modules/toyam-recorder). Mount it only while a video is
// recorded: before that the photo camera shows the picture, and two users of one camera would fight over it.
import { requireNativeView } from 'expo';
import type { ComponentType } from 'react';
import { View, type ViewProps } from 'react-native';
import { recorderAvailable } from './runtime';

const Native: ComponentType<ViewProps> = recorderAvailable() ? requireNativeView<ViewProps>('ToyamRecorder') : View;

export const RecorderPreview = (props: ViewProps) => <Native {...props} />;
