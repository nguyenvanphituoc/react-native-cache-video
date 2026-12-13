package com.cachevideo

import android.content.Context
import android.util.Base64
import com.facebook.react.bridge.Promise
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

// The file system methods of the module (spec: NativeCacheVideoHttpProxy.ts,
// `fs*`). Replaces react-native-blob-util's `fs`. iOS counterpart:
// CacheVideoHttpProxy+FileSystem.mm — the two answer the same.
//
// Work runs on a small pool, not on the module's own thread: reading a video
// segment must not hold up the proxy server's `respond` calls behind it.
internal object FileSystemOps {
  private class NotFound(message: String) : IOException(message)

  private val pool = Executors.newFixedThreadPool(2)

  // The two folders blob-util called CacheDir and DocumentDir, so a cache
  // written by an earlier version is found where it was left.
  fun dirs(context: Context): String =
    JSONObject()
      .put("cache", context.cacheDir.absolutePath)
      .put("document", context.filesDir.absolutePath)
      .toString()

  fun stat(path: String, promise: Promise) = run(promise) { statOf(file(path)).toString() }

  fun list(path: String, promise: Promise) = run(promise) {
    val folder = file(path)
    // As on iOS: a missing path is FS_NOT_FOUND, a file or an unreadable folder
    // is FS_FAILED.
    if (!folder.exists()) throw NotFound("not found: $path")
    val children = folder.listFiles() ?: throw IOException("not a readable folder: $path")
    // A child that is gone between the listing and its stat is left out, as on
    // iOS: only a missing folder rejects.
    JSONArray(children.mapNotNull { child -> try { statOf(child) } catch (e: NotFound) { null } }).toString()
  }

  fun mkdir(path: String, promise: Promise) = run(promise) {
    val folder = file(path)
    if (!folder.isDirectory && !folder.mkdirs()) {
      throw IOException("cannot create folder: $path")
    }
    null
  }

  // Nothing there is not an error: the call is for making sure it is gone.
  fun remove(path: String, promise: Promise) = run(promise) {
    val target = file(path)
    if (target.exists() && !target.deleteRecursively()) {
      throw IOException("cannot delete: $path")
    }
    null
  }

  // rename(2) replaces a file at `to` and is atomic within a volume. Across
  // volumes it fails; copying then deleting is the fallback.
  fun move(from: String, to: String, promise: Promise) = run(promise) {
    val source = existing(file(from), from)
    val dest = file(to)
    dest.parentFile?.mkdirs()
    if (!source.renameTo(dest)) {
      source.copyTo(dest, overwrite = true)
      source.delete()
    }
    null
  }

  fun copy(from: String, to: String, promise: Promise) = run(promise) {
    val source = existing(file(from), from)
    val dest = file(to)
    dest.parentFile?.mkdirs()
    source.copyTo(dest, overwrite = true)
    null
  }

  fun read(path: String, encoding: String, promise: Promise) = run(promise) {
    val bytes = existing(file(path), path).readBytes()
    if (encoding == "base64") {
      Base64.encodeToString(bytes, Base64.NO_WRAP)
    } else {
      // A file that is not valid UTF-8 is refused, as on iOS, not read with
      // replacement characters.
      try {
        Charsets.UTF_8.newDecoder()
          .onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT)
          .decode(ByteBuffer.wrap(bytes))
          .toString()
      } catch (e: CharacterCodingException) {
        throw IOException("the file is not valid UTF-8")
      }
    }
  }

  fun write(path: String, content: String, encoding: String, promise: Promise) = run(promise) {
    val target = file(path)
    target.parentFile?.mkdirs()
    target.writeBytes(
      if (encoding == "base64") Base64.decode(content, Base64.DEFAULT) else content.toByteArray(Charsets.UTF_8)
    )
    null
  }

  private fun file(path: String): File = File(path.removePrefix("file://"))

  private fun existing(file: File, path: String): File {
    if (!file.exists()) throw NotFound("nothing at $path")
    return file
  }

  private fun statOf(file: File): JSONObject {
    existing(file, file.path)
    return JSONObject()
      .put("type", if (file.isDirectory) "directory" else "file")
      .put("size", if (file.isDirectory) 0 else file.length())
      .put("path", file.path)
      .put("filename", file.name)
      .put("lastModified", file.lastModified())
  }

  private fun run(promise: Promise, work: () -> Any?) {
    pool.execute {
      try {
        promise.resolve(work())
      } catch (e: NotFound) {
        promise.reject("FS_NOT_FOUND", e.message, e)
      } catch (e: Exception) {
        promise.reject("FS_FAILED", e.message ?: "file system call failed", e)
      }
    }
  }
}
