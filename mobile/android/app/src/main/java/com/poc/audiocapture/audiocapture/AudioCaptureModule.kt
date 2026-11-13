package com.poc.audiocapture.audiocapture

import android.Manifest
import android.content.Context
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.view.WindowManager
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import android.app.Activity

/** Foreground, microphone-only PCM capture. No projection, phone audio or audio files. */
class AudioCaptureModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {
  private var wireId = ""
  private val transport = TranslationSocket({ type, data -> emit("TranslationWire", Arguments.createMap().apply {
    putString("id", wireId); putString("type", type); putString("data", data)
  }) }, { reason -> interrupt(reason) })
  @ReactMethod fun connectWire(id: String, url: String, token: String, promise: Promise) {
    try { wireId = id; transport.connect(url, token); promise.resolve(null) } catch (error: Exception) { promise.reject("WIRE", error.message, error) }
  }
  @ReactMethod fun sendWire(text: String) { runCatching { transport.text(text) } }
  @ReactMethod fun sendAudio(base64: String) { runCatching { transport.audio(Base64.decode(base64, Base64.NO_WRAP)) } }
  @ReactMethod fun closeWire() { transport.close() }
  @Volatile private var recorder: AudioRecord? = null
  private var worker: Thread? = null
  @Volatile private var overlayEnabled = false
  @Volatile private var foreground = false
  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var recordingCallback: AudioManager.AudioRecordingCallback? = null

  private var exportPromise: Promise? = null
  private var exportText: String? = null
  private val exportListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != 12014) return
      val promise = exportPromise ?: return
      val content = exportText ?: ""
      exportPromise = null; exportText = null
      if (resultCode != Activity.RESULT_OK || data?.data == null) { promise.resolve(null); return }
      val uri = data.data!!
      Thread({
        try { (context.contentResolver.openOutputStream(uri) ?: error("无法写入文件")).use { it.write(content.toByteArray(Charsets.UTF_8)) }; promise.resolve(uri.toString()) }
        catch (error: Exception) { promise.reject("EXPORT", error.message, error) }
      }, "yiyan-export").start()
    }
  }
  init { context.addLifecycleEventListener(this); context.addActivityEventListener(exportListener) }
  @ReactMethod fun exportFile(name: String, text: String, promise: Promise) {
    if (exportPromise != null) { promise.reject("BUSY", "请先完成当前导出"); return }
    try {
      val activity = currentActivity ?: error("请回到译言后导出")
      exportPromise = promise; exportText = text
      activity.startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE); type = when { name.endsWith(".srt", true) -> "application/x-subrip"; name.endsWith(".vtt", true) -> "text/vtt"; else -> "text/plain" }
        putExtra(Intent.EXTRA_TITLE, name.replace('\n', ' ').replace('\r', ' ').replace(Regex("[/\\\\:*?\"<>|]"), "_").take(120))
      }, 12014)
    } catch (error: Exception) { exportPromise = null; exportText = null; promise.reject("EXPORT", error.message, error) }
  }
  override fun getName() = "AudioCapture"
  @ReactMethod fun addListener(name: String) = Unit
  @ReactMethod fun removeListeners(count: Int) = Unit

  @Synchronized @ReactMethod fun startMic(promise: Promise) {
    if (!foreground || currentActivity == null) { promise.reject("BACKGROUND", "请回到译言再开启麦克风"); return }
    if (recorder != null) { promise.reject("BUSY", "麦克风已开启"); return }
    if (audioManager.mode == AudioManager.MODE_IN_CALL || audioManager.mode == AudioManager.MODE_IN_COMMUNICATION) {
      promise.reject("CALL_ACTIVE", "通话期间无法开启翻译麦克风"); return
    }
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      promise.reject("PERMISSION", "请允许麦克风权限"); return
    }
    var input: AudioRecord? = null
    try {
      val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      check(min > 0) { "设备不支持 16 kHz 麦克风录音" }
      input = AudioRecord(MediaRecorder.AudioSource.MIC, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, 6400))
      check(input.state == AudioRecord.STATE_INITIALIZED) { "麦克风初始化失败" }
      input.startRecording()
      check(input.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "麦克风正被其他应用占用" }
      val active = input
      recorder = active
      val origin = SystemClock.elapsedRealtime()
      if (Build.VERSION.SDK_INT >= 29) {
        recordingCallback = object : AudioManager.AudioRecordingCallback() {
          override fun onRecordingConfigChanged(configs: MutableList<android.media.AudioRecordingConfiguration>) {
            if (configs.any { it.clientAudioSessionId == active.audioSessionId && it.isClientSilenced }) interrupt("麦克风被系统或其他应用暂停，请回到译言后手动继续")
          }
        }
        audioManager.registerAudioRecordingCallback(recordingCallback!!, Handler(Looper.getMainLooper()))
      }
      currentActivity?.runOnUiThread { currentActivity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
      worker = Thread({
        val buffer = ByteArray(1280)
        while (recorder === active) {
          val count = active.read(buffer, 0, buffer.size)
          if (count < 0) { if (recorder === active) interrupt("麦克风连接中断，请检查设备后重试"); break }
          if (count > 0 && recorder === active) {
            val bytes = buffer.copyOf(count - count % 2)
            emit("MicFrame", Arguments.createMap().apply {
              putString("pcm", Base64.encodeToString(bytes, Base64.NO_WRAP))
              putDouble("offsetMs", (SystemClock.elapsedRealtime() - origin - bytes.size / 32).coerceAtLeast(0).toDouble())
              putDouble("level", PcmNormalizer.calculateRms(bytes).toDouble())
            })
          }
        }
      }, "yiyan-microphone").also { it.start() }
      promise.resolve(null)
    } catch (error: Exception) {
      if (recorder != null) stopInternal() else runCatching { input?.release() }
      promise.reject("MIC_FAILED", error.message, error)
    }
  }

  @ReactMethod fun stopMic(promise: Promise) { stopInternal(); promise.resolve(null) }
  @Synchronized private fun stopInternal() {
    overlayEnabled = false
    context.stopService(Intent(context, SubtitleService::class.java))
    emit("OverlayChanged", Arguments.createMap().apply { putBoolean("enabled", false) })
    val active = recorder
    recorder = null
    runCatching { active?.stop() }
    val thread = worker
    worker = null
    if (thread !== Thread.currentThread()) thread?.join(500)
    runCatching { active?.release() }
    recordingCallback?.let { audioManager.unregisterAudioRecordingCallback(it) }
    recordingCallback = null
    currentActivity?.runOnUiThread { currentActivity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
  }
  private fun interrupt(reason: String) {
    if (recorder == null) return
    stopInternal()
    emit("MicInterrupted", Arguments.createMap().apply { putString("message", reason) })
  }
  override fun onHostResume() { foreground = true }
  override fun onHostPause() { foreground = false; if (!overlayEnabled) interrupt("已离开译言，麦克风已关闭。返回后可手动继续") }
  override fun onHostDestroy() { foreground = false; stopInternal() }
  override fun invalidate() { stopInternal(); transport.shutdown(); SubtitleService.stopCapture = null; SubtitleService.serviceEnded = null; context.removeLifecycleEventListener(this); context.removeActivityEventListener(exportListener); exportPromise?.reject("CLOSED", "导出已取消"); exportPromise = null; exportText = null; super.invalidate() }
  private fun emit(name: String, data: WritableMap) {
    if (context.hasActiveReactInstance()) context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(name, data)
  }

  @ReactMethod fun overlayAllowed(promise: Promise) { promise.resolve(android.provider.Settings.canDrawOverlays(context)) }
  @ReactMethod fun requestOverlay(promise: Promise) {
    try { currentActivity?.startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:${context.packageName}"))) ?: error("请返回译言后重试"); promise.resolve(null) }
    catch (error: Exception) { promise.reject("OVERLAY", error.message, error) }
  }
  @ReactMethod fun setOverlay(enabled: Boolean, promise: Promise) {
    try {
      if (enabled) {
        check(foreground && recorder != null) { "请在译言前台开始翻译后再开启悬浮字幕" }
        check(android.provider.Settings.canDrawOverlays(context)) { "请允许悬浮窗权限" }
        SubtitleService.stopCapture = { reason -> interrupt(reason) }
        SubtitleService.serviceEnded = { if (overlayEnabled) interrupt("悬浮字幕服务已停止，麦克风已关闭") }
        ContextCompat.startForegroundService(context, Intent(context, SubtitleService::class.java))
        overlayEnabled = true
      } else {
        overlayEnabled = false; context.stopService(Intent(context, SubtitleService::class.java))
        if (!foreground) interrupt("悬浮字幕已关闭，麦克风已暂停")
      }
      promise.resolve(null)
    } catch (error: Exception) { promise.reject("OVERLAY", error.message, error) }
  }
  @ReactMethod fun updateOverlay(source: String, target: String, size: Double, bilingual: Boolean) {
    val handler = Handler(Looper.getMainLooper())
    fun update(retries: Int) {
      if (!overlayEnabled) return
      val service = SubtitleService.instance
      if (service != null) service.update(source, target, size.toFloat(), bilingual)
      else if (retries > 0) handler.postDelayed({ update(retries - 1) }, 100)
    }
    handler.post { update(10) }
  }

  private val prefs get() = context.getSharedPreferences("yiyan_preferences", Context.MODE_PRIVATE)
  @ReactMethod fun storePreference(key: String, value: String, promise: Promise) {
    if (prefs.edit().putString(key, value).commit()) promise.resolve(null) else promise.reject("STORAGE", "无法保存设置")
  }
  @ReactMethod fun getPreference(key: String, promise: Promise) { promise.resolve(prefs.getString(key, null)) }
  @ReactMethod fun removePreference(key: String, promise: Promise) {
    if (prefs.edit().remove(key).commit()) promise.resolve(null) else promise.reject("STORAGE", "无法清除设置")
  }
  @ReactMethod fun copyText(text: String, promise: Promise) {
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("译言", text)); promise.resolve(null)
  }
  @ReactMethod fun readText(uri: String, promise: Promise) {
    try {
      val file = File(android.net.Uri.parse(uri).path ?: "")
      check(file.canonicalPath.startsWith(context.cacheDir.canonicalPath + File.separator)) { "文件不可访问" }
      check(file.length() <= 128 * 1024) { "字幕文件过大，请在桌面端处理" }
      promise.resolve(file.readText(Charsets.UTF_8).removePrefix("\uFEFF"))
    } catch (error: Exception) { promise.reject("READ", error.message, error) }
  }
  @ReactMethod fun discardFile(uri: String, promise: Promise) {
    val file = File(android.net.Uri.parse(uri).path ?: "")
    if (file.canonicalPath.startsWith(File(context.cacheDir, "imports").canonicalPath + File.separator)) file.delete()
    promise.resolve(null)
  }
  @ReactMethod fun shareTextFile(name: String, text: String, promise: Promise) {
    try {
      val folder = File(context.cacheDir, "exports").apply { mkdirs() }
      folder.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }?.forEach { it.delete() }
      val file = File(folder, name.replace('\n', ' ').replace('\r', ' ').replace(Regex("[^\\p{L}\\p{N}._ -]"), "_").take(120).ifBlank { "译言.txt" })
      file.writeText(text)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
      val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"; putExtra(Intent.EXTRA_STREAM, uri)
        clipData = ClipData.newRawUri(file.name, uri); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      currentActivity?.startActivity(Intent.createChooser(intent, "保存或分享")) ?: error("请回到译言后重试")
      promise.resolve(null)
    } catch (error: Exception) { promise.reject("SHARE", error.message, error) }
  }
}
