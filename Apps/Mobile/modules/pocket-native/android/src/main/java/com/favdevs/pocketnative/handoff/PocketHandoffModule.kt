package com.favdevs.pocketnative.handoff

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.system.ErrnoException
import android.system.Os
import androidx.core.content.FileProvider
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.JavaScriptThrowable
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext
import io.github.expo.modules.v2.react.currentActivity
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * JS module `PocketHandoff` (`src/handoff.ts` `PocketHandoffAndroidModule`), Android side of the
 * hand-off to AI Cut (`docs/clip-metadata.md` §6). TypeScript decides what a batch holds, writes
 * its sidecars and `handoff.json` into the batch's cache folder and names every file; this puts
 * the clips beside them under their batch names (a hard link, else a copy that must fit) and sends
 * the folder's files to AI Cut with one explicit `ACTION_SEND_MULTIPLE`, or the system chooser
 * when AI Cut is not installed.
 *
 * URIs come from expo-sharing's FileProvider (`<applicationId>.SharingFileProvider`, which serves
 * the app's files and cache folders); `<queries>` for AI Cut is in this module's manifest.
 */
@ExpoModule("PocketHandoff")
class PocketHandoffModule : Module() {
  class HandoffException(message: String) : JavaScriptThrowable(message) {
    override val code: String get() = "ERR_POCKET_HANDOFF"
  }

  @JS
  fun status(): Map<String, Any?> = mapOf("aiCutInstalled" to PocketHandoffSender.installed(androidContext))

  /** Resolves `direct` (AI Cut was asked) or `chooser` (AI Cut is not installed). */
  @JS
  suspend fun send(request: Map<String, Any?>): String {
    val ctx = androidContext
    val folder = (request["folder"] as? String)?.let(PocketHandoffSender::fileOf) ?: throw HandoffException("No batch folder.")
    val sources = strings(request["sources"])
    val names = strings(request["names"])
    val mimeTypes = strings(request["mimeTypes"])
    val title = (request["title"] as? String) ?: "Send to AI Cut"
    if (sources.isEmpty() || sources.size != names.size || mimeTypes.size != names.size) throw HandoffException("Not a batch.")
    val files = withContext(Dispatchers.IO) {
      try {
        PocketHandoffSender.stage(ctx, folder, sources, names)
      } catch (e: IOException) {
        throw HandoffException(e.message ?: "Could not prepare the batch.")
      }
    }
    return withContext(Dispatchers.Main) {
      try {
        PocketHandoffSender.send(ctx, currentActivity, files, mimeTypes, title)
      } catch (e: Exception) {
        throw HandoffException(e.message ?: "Could not open AI Cut.")
      }
    }
  }

  private fun strings(value: Any?): List<String> = (value as? List<*>)?.map { it as? String ?: "" } ?: emptyList()
}

internal object PocketHandoffSender {
  const val AI_CUT_PACKAGE = "video.sondr.app"
  const val EXTRA_SOURCE = "video.sondr.extra.SOURCE"
  const val SOURCE = "pocketmonitor"
  /** Kept free when a clip must be copied rather than linked. */
  private const val SPARE_BYTES = 200L * 1024 * 1024
  /** Batch folders older than this are removed when the next batch is sent. */
  private const val KEEP_MS = 48L * 3600 * 1000

  fun installed(ctx: Context): Boolean = try {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ctx.packageManager.getPackageInfo(AI_CUT_PACKAGE, PackageManager.PackageInfoFlags.of(0))
    } else {
      @Suppress("DEPRECATION")
      ctx.packageManager.getPackageInfo(AI_CUT_PACKAGE, 0)
    }
    true
  } catch (_: PackageManager.NameNotFoundException) {
    false
  }

  fun fileOf(source: String): File? = when {
    source.startsWith("file:") -> Uri.parse(source).path?.let(::File)
    source.startsWith("/") -> File(source)
    else -> null
  }

  private fun safeName(name: String): Boolean =
    name.isNotEmpty() && !name.startsWith(".") && !name.contains('/') && !name.contains('\u0000') && name.toByteArray().size <= 255

  /**
   * Every file in `folder` under its batch name, in order. The folder must be in the app's cache
   * (that is what the FileProvider serves and what is cleaned up). Clips are hard-linked: the
   * download and the batch are on the same internal volume, so nothing is copied; a link that
   * fails falls back to a copy after a free-space check.
   */
  fun stage(ctx: Context, folder: File, sources: List<String>, names: List<String>): List<File> {
    val cache = ctx.cacheDir.canonicalFile
    val dir = folder.canonicalFile
    if (!dir.path.startsWith(cache.path + File.separator)) throw IOException("The batch folder is not in the app's cache.")
    if (!dir.exists() && !dir.mkdirs()) throw IOException("Could not make the batch folder.")
    cleanOld(dir)
    val seen = HashSet<String>()
    val out = ArrayList<File>(names.size)
    for ((source, name) in sources.zip(names)) {
      if (!safeName(name) || !seen.add(name.lowercase())) throw IOException("Not a file name for a batch: $name")
      val src = fileOf(source)?.takeIf { it.isFile } ?: throw IOException("$name is no longer on this phone.")
      val dest = File(dir, name)
      if (src.canonicalPath != dest.canonicalPath) {
        if (dest.exists()) dest.delete()
        try {
          Os.link(src.path, dest.path)
        } catch (_: ErrnoException) {
          val free = dir.usableSpace
          if (src.length() + SPARE_BYTES > free) throw IOException("Not enough space to prepare $name.")
          src.copyTo(dest, overwrite = true)
        }
      }
      out.add(dest)
    }
    return out
  }

  private fun cleanOld(current: File) {
    val parent = current.parentFile ?: return
    val now = System.currentTimeMillis()
    parent.listFiles()?.forEach { f ->
      if (f.isDirectory && f.canonicalPath != current.canonicalPath && now - f.lastModified() > KEEP_MS) f.deleteRecursively()
    }
  }

  fun send(ctx: Context, activity: Activity?, files: List<File>, mimeTypes: List<String>, title: String): String {
    val authority = "${ctx.packageName}.SharingFileProvider"
    val uris = ArrayList<Uri>(files.map { FileProvider.getUriForFile(ctx, authority, it) })
    fun base(): Intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
      type = "*/*"
      putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
      clipData = ClipData(ClipDescription("Pocket Monitor", mimeTypes.distinct().toTypedArray()), ClipData.Item(uris[0])).also { clip ->
        uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
      }
      putExtra(EXTRA_SOURCE, SOURCE)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    fun start(intent: Intent) {
      if (activity != null) activity.startActivity(intent) else ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    if (installed(ctx)) {
      try {
        start(base().setPackage(AI_CUT_PACKAGE))
        return "direct"
      } catch (_: ActivityNotFoundException) {
        // An AI Cut without the share target: the chooser below.
      }
    }
    val target = base()
    start(
      Intent.createChooser(target, title).apply {
        clipData = target.clipData
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      },
    )
    return "chooser"
  }
}
