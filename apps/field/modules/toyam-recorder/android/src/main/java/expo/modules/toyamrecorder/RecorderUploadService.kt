// D91: runs the JS task "ToyamRecorderUpload" (src/recorder/uploadTask.ts): takes finished parts over into the outbox
// and sends what can be sent. React Native starts JS for it when the app is closed, and keeps JS timers running while
// the screen is off, which it does not do for a paused app otherwise. Started from a foreground service only.
package expo.modules.toyamrecorder

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class RecorderUploadService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    HeadlessJsTaskConfig("ToyamRecorderUpload", Arguments.createMap(), TIMEOUT_MS, true)

  private companion object {
    const val TIMEOUT_MS = 10 * 60_000L
  }
}
