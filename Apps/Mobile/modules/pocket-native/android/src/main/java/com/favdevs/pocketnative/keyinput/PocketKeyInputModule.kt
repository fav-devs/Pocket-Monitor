package com.favdevs.pocketnative.keyinput

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.Window
import io.github.expo.modules.v2.Event
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext
import io.github.expo.modules.v2.react.currentActivity

/**
 * JS module `PocketKeyInput` (`src/types.ts` `PocketKeyInputNativeModule`): the Bluetooth remote
 * shutter and volume-key record (OpenPocketCine `38ae03a`, `d84b86b`; OpenCine
 * `MonitorRemoteShutterKeyMap`).
 *
 * While armed (JS arms it only with the live view in front), the resumed Activity's
 * [Window.Callback] is wrapped and these keys are consumed, so the system volume does not move:
 * volume up/down, play/pause and the headset hook toggle recording; play and record start it;
 * pause and stop stop it. Key-up and auto-repeat are consumed too, and presses within 0.6 s of the
 * last count once. A [MediaSession] is active only while armed, so a remote that sends media keys
 * over Bluetooth (AVRCP) reaches this app rather than a music player. Everything else passes
 * through untouched.
 *
 * Same Window.Callback caveat as PocketGamepad: [disarm] restores the original only when ours is
 * still the installed callback.
 */
@ExpoModule("PocketKeyInput")
class PocketKeyInputModule : Module() {
  @Event("onPress")
  val onPress: io.github.expo.modules.v2.events.Event<Map<String, Any?>> = event()

  private val main = Handler(Looper.getMainLooper())
  // Main thread.
  private var armed = false
  private var wrapped: Pair<Window, KeyWindowCallback>? = null
  private var lifecycle: Application.ActivityLifecycleCallbacks? = null
  private var media: MediaSession? = null
  private var lastPressMs = 0L

  @JS
  fun isAvailable(): Boolean = true

  @JS
  fun arm() {
    main.post { armOnMain() }
  }

  @JS
  fun disarm() {
    main.post { disarmOnMain() }
  }

  override fun onDestroy() {
    main.post { disarmOnMain() }
  }

  private fun armOnMain() {
    if (armed) return
    armed = true
    lastPressMs = 0L
    val app = androidContext.applicationContext as Application
    val callbacks = object : Application.ActivityLifecycleCallbacks {
      override fun onActivityResumed(activity: Activity) = attach(activity)
      override fun onActivityPaused(activity: Activity) {
        if (wrapped?.first === activity.window) detach()
      }
      override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit
      override fun onActivityStarted(activity: Activity) = Unit
      override fun onActivityStopped(activity: Activity) = Unit
      override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
      override fun onActivityDestroyed(activity: Activity) = Unit
    }
    app.registerActivityLifecycleCallbacks(callbacks)
    lifecycle = callbacks
    currentActivity?.let(::attach)
    media = runCatching {
      MediaSession(androidContext, "PocketMonitorRemoteShutter").apply {
        setCallback(
          object : MediaSession.Callback() {
            override fun onMediaButtonEvent(mediaButtonIntent: Intent): Boolean {
              @Suppress("DEPRECATION")
              val event = mediaButtonIntent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT) ?: return false
              return onKey(event, "media")
            }
          },
          main,
        )
        setPlaybackState(
          PlaybackState.Builder()
            .setActions(
              PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or PlaybackState.ACTION_STOP,
            )
            .setState(PlaybackState.STATE_PAUSED, 0, 1f, SystemClock.elapsedRealtime())
            .build(),
        )
        isActive = true
      }
    }.getOrNull()
  }

  private fun disarmOnMain() {
    if (!armed) return
    armed = false
    detach()
    lifecycle?.let { (androidContext.applicationContext as Application).unregisterActivityLifecycleCallbacks(it) }
    lifecycle = null
    media?.let {
      runCatching { it.isActive = false }
      runCatching { it.release() }
    }
    media = null
  }

  private fun attach(activity: Activity) {
    val window = activity.window ?: return
    if (wrapped?.first === window && window.callback === wrapped?.second) return
    detach()
    val original = window.callback ?: return
    val wrapper = KeyWindowCallback(original) { onKey(it, "volume") }
    window.callback = wrapper
    wrapped = window to wrapper
  }

  private fun detach() {
    val (window, wrapper) = wrapped ?: return
    wrapped = null
    if (window.callback === wrapper) window.callback = wrapper.original
  }

  /** True when consumed. Main thread. */
  private fun onKey(event: KeyEvent, via: String): Boolean {
    if (!armed) return false
    val command = commandFor(event.keyCode) ?: return false
    if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount > 0) return true
    val now = SystemClock.uptimeMillis()
    if (lastPressMs != 0L && now - lastPressMs < DEBOUNCE_MS) return true
    lastPressMs = now
    val source = if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) "volume" else via
    onPress.emit(mapOf("command" to command, "source" to source))
    return true
  }

  private companion object {
    const val DEBOUNCE_MS = 600L

    fun commandFor(keyCode: Int): String? = when (keyCode) {
      KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> "toggle"
      KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_RECORD -> "start"
      KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
      else -> null
    }
  }
}

/** Forwards every [Window.Callback] call to [original], taking the shutter keys first. */
internal class KeyWindowCallback(
  val original: Window.Callback,
  private val onKey: (KeyEvent) -> Boolean,
) : Window.Callback by original {
  override fun dispatchKeyEvent(event: KeyEvent): Boolean = onKey(event) || original.dispatchKeyEvent(event)
}
