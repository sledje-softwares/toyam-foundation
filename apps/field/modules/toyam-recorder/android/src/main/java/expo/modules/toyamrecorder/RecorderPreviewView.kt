// Live picture of a running video recording (camera screen, Video mode). The service owns the camera; this view only
// lends it a SurfaceTexture. Without the view (screen locked, app in the background, the old record screen) the service
// records exactly as before. The whole recorded frame is shown (fitted, never cropped), so the operator sees what the
// office will get.
package expo.modules.toyamrecorder

import android.content.Context
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

class RecorderPreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  private val textureView = TextureView(context)
  private var texture: SurfaceTexture? = null
  private var contentWidth = 720
  private var contentHeight = 1280

  init {
    setBackgroundColor(Color.BLACK)
    textureView.surfaceTextureListener = this
    addView(textureView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    textureView.layout(0, 0, r - l, b - t)
    fit()
  }

  /** Upright size of the recorded picture, told by the service once the camera is open (main thread). */
  fun setContentSize(width: Int, height: Int) {
    if (width <= 0 || height <= 0) return
    contentWidth = width
    contentHeight = height
    fit()
  }

  private fun fit() {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f) return
    val content = contentWidth.toFloat() / contentHeight
    val view = w / h
    val m = Matrix()
    // TextureView stretches the picture over the whole view; undo the stretch on the longer side
    if (view > content) m.setScale(content / view, 1f, w / 2, h / 2) else m.setScale(1f, view / content, w / 2, h / 2)
    textureView.setTransform(m)
  }

  // Nobody reads the texture while the window is hidden, and a full queue could stall the recording: take it away then.
  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    val t = texture ?: return
    if (visibility == View.VISIBLE) RecorderService.attachPreview(this, t) else RecorderService.detachPreview(t, release = false)
  }

  override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
    texture = surface
    fit()
    if (windowVisibility == View.VISIBLE) RecorderService.attachPreview(this, surface)
  }

  override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = fit()

  override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
    texture = null
    RecorderService.detachPreview(surface, release = true)
    return false // the service releases it once the camera has stopped writing to it
  }

  override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
}
