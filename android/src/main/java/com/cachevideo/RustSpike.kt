package com.cachevideo

import android.content.Context
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import java.io.File
import java.util.zip.ZipInputStream
import kotlin.concurrent.thread

// Spike only, not a public API: starts the Rust file server on the sample the
// app carries and makes one HTTPS request with the platform certificate verifier.
// See shapeup/rust-core-spike/spec/contracts/rust-core.contract.md
internal object RustSpike {
  private const val TAG = "RncvSpike"
  // written by android/build.gradle when the sample has been generated
  private const val SAMPLE_ASSET = "rncv-spike-sample.zip"

  private var root: File? = null

  fun start(context: Context, certificateUrl: String, promise: Promise) {
    // unpacking and the certificate request both block
    thread(name = "rncv-spike") {
      try {
        val sampleRoot = unpackSample(context)
        // false is reported by `certificate` itself and does not stop playback
        RustSpikeNative.init(context)
        val port = RustSpikeNative.start(sampleRoot.path, context.cacheDir.path)
        if (port < 0) {
          reject(promise, "the Rust server did not start (code $port)", null)
          return@thread
        }
        val certificate = RustSpikeNative.certificate(certificateUrl)
        Log.i(TAG, "RNCV_SPIKE port=$port certificate=$certificate")
        val result = Arguments.createMap()
        result.putInt("port", port)
        result.putString("certificate", certificate)
        promise.resolve(result)
      } catch (e: LinkageError) {
        reject(promise, "the Rust core is not in this build", e)
      } catch (e: Exception) {
        reject(promise, e.message ?: e.toString(), e)
      }
    }
  }

  // Outside `files` and `cache`, so the sample is never counted as media the
  // library cached. Unpacked once per process: the server may be reading it.
  @Synchronized
  private fun unpackSample(context: Context): File {
    root?.let { return it }
    val target = File(context.noBackupFilesDir, "rncv-spike")
    val archive = try {
      context.assets.open(SAMPLE_ASSET)
    } catch (e: java.io.IOException) {
      throw IllegalStateException("the sample is not in the app assets", e)
    }
    ZipInputStream(archive).use { zip ->
      target.deleteRecursively()
      var entry = zip.nextEntry
      while (entry != null) {
        val file = File(target, entry.name)
        check(file.canonicalPath.startsWith(target.canonicalPath + File.separator)) {
          "sample entry outside the folder: ${entry?.name}"
        }
        if (!entry.isDirectory) {
          file.parentFile?.mkdirs()
          file.outputStream().use { zip.copyTo(it) }
        }
        entry = zip.nextEntry
      }
    }
    root = target
    return target
  }

  private fun reject(promise: Promise, reason: String, cause: Throwable?) {
    Log.w(TAG, "RNCV_SPIKE RUST_START_FAILED: $reason")
    promise.reject("RUST_START_FAILED", reason, cause)
  }
}
