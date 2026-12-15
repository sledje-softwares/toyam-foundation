// D91: the JS half of RecorderUploadService (modules/toyam-recorder). Registered from the app's entry file (index.js),
// not from a screen: Android may start JS only for this task, and then no screen is ever loaded.
import { AppRegistry } from 'react-native';
import { runRecorderUpload } from './shortcutRuntime';

AppRegistry.registerHeadlessTask('ToyamRecorderUpload', () => async () => {
  await runRecorderUpload().catch((e: unknown) => console.log(`recorder upload: ${e instanceof Error ? e.message : String(e)}`));
});
