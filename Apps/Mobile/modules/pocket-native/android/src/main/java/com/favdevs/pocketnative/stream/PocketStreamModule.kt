package com.favdevs.pocketnative.stream

import io.github.expo.modules.v2.Event
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * JS module `PocketStream` (`src/types.ts` `PocketStreamNativeModule`): live streaming of the
 * camera's decoded picture and this phone's microphone over RTMPS (docs/live-streaming.md).
 * One stream at a time; a new start replaces a running one. The options' stream key is handed to
 * the engine only; it is never logged and is redacted from any server text in `onStatus`.
 *
 * Discovered by the v2 Gradle plugin; not listed in expo-module.config.json `android.modules`.
 */
@ExpoModule("PocketStream")
class PocketStreamModule : Module() {
  @Event("onStatus")
  val onStatus: io.github.expo.modules.v2.events.Event<Map<String, Any?>> = event()

  @Volatile private var publisher: StreamPublisher? = null

  @JS
  fun isAvailable(): Boolean = StreamVideo.isAvailable()

  @JS
  suspend fun start(options: Map<String, Any?>) {
    fun string(key: String) = options[key] as? String ?: throw IllegalArgumentException("$key is required")
    fun int(key: String, fallback: Int) = (options[key] as? Number)?.toInt() ?: fallback
    val target = StreamTarget(
      host = string("host"),
      port = int("port", 443).coerceIn(1, 65535),
      app = options["app"] as? String ?: "",
      tcUrl = string("tcUrl"),
      streamKey = string("streamKey"),
      encrypted = options["encrypted"] as? Boolean ?: true,
    )
    val o = StreamPublisher.Options(
      sessionId = string("sessionId"),
      target = target,
      width = int("width", 1280) and 1.inv(),
      height = int("height", 720) and 1.inv(),
      frameRate = (options["frameRate"] as? Number)?.toDouble() ?: 30.0,
      videoBitrateBps = int("videoBitrateBps", 4_500_000),
      keyframeIntervalSeconds = int("keyframeIntervalSeconds", 2),
      audio = options["audio"] as? Boolean ?: false,
      audioBitrateBps = int("audioBitrateBps", 128_000),
      audioSampleRate = int("audioSampleRate", 48_000),
      audioChannels = int("audioChannels", 2).coerceIn(1, 2),
      crop = options["fit"] == "centerCrop",
    )
    publisher?.stop()
    lateinit var created: StreamPublisher
    created = StreamPublisher(o) { status ->
      onStatus.emit(status)
      if (status["phase"] == "ended" && publisher === created) publisher = null
    }
    publisher = created
    try {
      withContext(Dispatchers.IO) { created.start() }
    } catch (e: Exception) {
      if (publisher === created) publisher = null
      throw e
    }
  }

  @JS
  fun stop() {
    publisher?.stop()
  }

  override fun onDestroy() {
    publisher?.stop()
    publisher = null
  }
}
