package expo.modules.mantacrashcapture

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MantaCrashCaptureModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MantaCrashCapture")

    Function("pendingNativeCrashes") {
      val context = appContext.reactContext ?: return@Function "[]"
      NativeCrashLog.pending(context.applicationContext)
    }

    Function("acknowledgeNativeCrashes") { ack: String ->
      appContext.reactContext?.let { NativeCrashLog.acknowledge(it.applicationContext, ack) }
      Unit
    }

    // On the main thread, so no JS call frame turns it into a JS error.
    Function("crashForTest") {
      Handler(Looper.getMainLooper()).post { throw IllegalStateException("Manta crash test: native ${System.nanoTime() % 10000}") }
    }
  }
}
