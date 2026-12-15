// App entry. Tasks Android can start without opening the app must be defined here, before (and without) any screen:
// expo-router loads the route files, app/_layout.tsx included, only when it draws them.
import './src/outbox/background';
import './src/recorder/uploadTask';
import 'expo-router/entry';
