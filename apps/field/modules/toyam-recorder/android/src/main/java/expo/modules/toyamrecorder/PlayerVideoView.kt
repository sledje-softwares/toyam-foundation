// Picture of the app's player (D86 playback; video recordings on the crop screen and in their bubble, and video files
// in the file sheet). The module's one MediaPlayer draws into the surface of ONE view: the newest mounted view whose
// `active` prop is true (JS sets it on the view of whoever owns the player). Other views stay black; JS covers a view
// with a still frame whenever nothing is playing, so this view only matters during playback. Main thread only.
package expo.modules.toyamrecorder

import android.content.Context
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

class PlayerVideoView(context: Context, appContext: AppContext) : ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  private val textureView = TextureView(context)
  private var surface: Surface? = null
  private var wantActive = false

  init {
    setBackgroundColor(Color.BLACK)
    textureView.surfaceTextureListener = this
    addView(textureView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  fun setActive(on: Boolean) {
    wantActive = on
    wanting.remove(this)
    if (on) wanting.add(this) // newest active view wins
    pick()
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    textureView.layout(0, 0, r - l, b - t)
    fit()
  }

  /** Letterbox: the whole frame, never cropped or stretched (same math as RecorderPreviewView). */
  internal fun fit() {
    val w = width.toFloat()
    val h = height.toFloat()
    if (w <= 0f || h <= 0f || videoW <= 0 || videoH <= 0) {
      textureView.setTransform(null)
      return
    }
    val content = videoW.toFloat() / videoH
    val view = w / h
    val m = Matrix()
    if (view > content) m.setScale(content / view, 1f, w / 2, h / 2) else m.setScale(1f, view / content, w / 2, h / 2)
    textureView.setTransform(m)
  }

  private fun usable(): Boolean = wantActive && surface != null && windowVisibility == View.VISIBLE

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    pick()
  }

  override fun onSurfaceTextureAvailable(st: SurfaceTexture, width: Int, height: Int) {
    surface = Surface(st)
    if (wantActive && this !in wanting) wanting.add(this)
    fit()
    pick()
  }

  override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, width: Int, height: Int) = fit()

  override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
    val s = surface
    surface = null
    pick() // the player lets go of this surface before it is released
    runCatching { s?.release() }
    return true
  }

  override fun onSurfaceTextureUpdated(st: SurfaceTexture) = Unit

  override fun onDetachedFromWindow() {
    wanting.remove(this)
    pick()
    super.onDetachedFromWindow()
  }

  companion object {
    private val wanting = LinkedHashSet<PlayerVideoView>()
    private var current: PlayerVideoView? = null

    /** Upright size of the loaded video (0 = unknown / sound only), from the player. */
    internal var videoW = 0
    internal var videoH = 0

    /** Set by the module: hand this surface (or none) to the player. */
    internal var onSurface: ((Surface?) -> Unit)? = null

    /** The surface a newly loaded file should draw into. */
    internal fun surface(): Surface? = current?.surface

    internal fun videoSize(w: Int, h: Int) {
      videoW = w
      videoH = h
      current?.fit()
    }

    private fun pick() {
      val next = wanting.lastOrNull { it.usable() }
      if (next === current) return
      current = next
      runCatching { onSurface?.invoke(next?.surface) }
      next?.fit()
    }
  }
}
