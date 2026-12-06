package com.poc.audiocapture.audiocapture

import android.app.*
import android.content.*
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.*
import android.provider.Settings
import android.view.*
import android.widget.*
import androidx.core.app.NotificationCompat
import com.poc.audiocapture.MainActivity
import com.poc.audiocapture.R

/** Explicitly enabled floating lyrics; foreground microphone service with an always-visible stop. */
class SubtitleService : Service() {
  private var panel: LinearLayout? = null
  private lateinit var windowManager: WindowManager
  private lateinit var params: WindowManager.LayoutParams
  private lateinit var source: TextView
  private lateinit var target: TextView
  private var size = 24f
  private var requestedSize = 0f
  private var bilingual = true
  private var requestedBilingual: Boolean? = null
  private val handler = Handler(Looper.getMainLooper())
  private val guard = object : Runnable {
    override fun run() {
      if (!Settings.canDrawOverlays(this@SubtitleService)) { stopCapture?.invoke("悬浮窗权限已关闭，麦克风已暂停"); stopSelf(); return }
      val manager = getSystemService(AUDIO_SERVICE) as android.media.AudioManager
      if (manager.mode == android.media.AudioManager.MODE_IN_CALL || manager.mode == android.media.AudioManager.MODE_IN_COMMUNICATION) {
        stopCapture?.invoke("检测到通话，麦克风翻译已暂停"); stopSelf(); return
      }
      handler.postDelayed(this, 600)
    }
  }
  private val screenReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) { if (intent?.action == Intent.ACTION_SCREEN_OFF) { stopCapture?.invoke("屏幕已锁定，麦克风翻译已暂停"); stopSelf() } }
  }
  override fun onBind(intent: Intent?) = null
  override fun onCreate() {
    super.onCreate(); instance = this
    val notificationManager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    notificationManager.createNotificationChannel(NotificationChannel("translation_mic", "实时翻译麦克风", NotificationManager.IMPORTANCE_LOW))
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
    val stop = PendingIntent.getService(this, 1, Intent(this, SubtitleService::class.java).setAction("STOP"), flags)
    val notification = NotificationCompat.Builder(this, "translation_mic").setSmallIcon(R.drawable.ic_translation_notification)
        .setContentTitle("译言 · 麦克风翻译中").setContentText("仅采集麦克风，点击返回；锁屏或通话时暂停")
        .setContentIntent(open).setOngoing(true).setSilent(true).addAction(0, "停止麦克风", stop).build()
    try {
      if (Build.VERSION.SDK_INT >= 30) startForeground(3201, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) else startForeground(3201, notification)
      showPanel()
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF), RECEIVER_NOT_EXPORTED)
      else registerReceiver(screenReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF))
      handler.post(guard)
    } catch (error: Exception) { stopCapture?.invoke("无法开启悬浮字幕，麦克风已暂停，请检查权限"); stopSelf() }
  }
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == "STOP") { stopCapture?.invoke("已从通知停止麦克风"); stopSelf() }
    return START_NOT_STICKY
  }
  override fun onTaskRemoved(rootIntent: Intent?) { stopCapture?.invoke("译言已关闭，麦克风已停止"); stopSelf() }
  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null); runCatching { unregisterReceiver(screenReceiver) }
    panel?.let { runCatching { windowManager.removeView(it) } }; panel = null; instance = null
    serviceEnded?.invoke(); stopForeground(STOP_FOREGROUND_REMOVE); super.onDestroy()
  }
  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
  private fun text(value: String, sp: Float, color: String) = TextView(this).apply {text = value; textSize = sp; setTextColor(Color.parseColor(color)); setPadding(dp(4), dp(4), dp(4), dp(4))}
  private fun showPanel() {
    windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
    val width = resources.displayMetrics.widthPixels
    params = WindowManager.LayoutParams(minOf(width - dp(24), dp(420)), WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
        PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.START; x = dp(12); y = dp(100) }
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL; setPadding(dp(12), dp(8), dp(12), dp(12))
      background = GradientDrawable().apply { setColor(Color.parseColor("#EE24382D")); cornerRadius = dp(22).toFloat(); setStroke(dp(1), Color.parseColor("#55758A74")) }
      elevation = dp(8).toFloat()
    }
    val header = text("译言 · 麦克风开启　⠿ 拖动", 12f, "#CAD7C6").apply { minHeight = dp(40); contentDescription = "拖动移动悬浮字幕" }
    header.setOnClickListener { startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)) }
    var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
    header.setOnTouchListener { _, event ->
      when (event.action) {
        MotionEvent.ACTION_DOWN -> {downX = event.rawX; downY = event.rawY; startX = params.x; startY = params.y; true}
        MotionEvent.ACTION_MOVE -> {params.x = (startX + event.rawX - downX).toInt().coerceIn(0, (resources.displayMetrics.widthPixels - params.width).coerceAtLeast(0)); params.y = (startY + event.rawY - downY).toInt().coerceIn(0, (resources.displayMetrics.heightPixels - root.height).coerceAtLeast(0)); windowManager.updateViewLayout(root, params); true}
        MotionEvent.ACTION_UP -> { if (kotlin.math.abs(event.rawX - downX) < dp(6) && kotlin.math.abs(event.rawY - downY) < dp(6)) header.performClick(); true }
        else -> true
      }
    }
    root.addView(header)
    source = text("正在聆听…", 17f, "#CAD7C6").apply {maxLines = 3}
    target = text("等你说第一句话", size, "#FFFFFF").apply {maxLines = 5; setTypeface(null, Typeface.BOLD); setLineSpacing(dp(3).toFloat(), 1.1f)}
    root.addView(source); root.addView(target)
    val actions = LinearLayout(this).apply {orientation = LinearLayout.HORIZONTAL}
    fun button(label: String, action: () -> Unit) { actions.addView(text(label, 13f, "#F4F5EE").apply {gravity = Gravity.CENTER; minHeight = dp(44); isClickable = true; contentDescription = label; setOnClickListener {action()}}, LinearLayout.LayoutParams(0, dp(44), 1f)) }
    button("A−") {size = (size - 2).coerceAtLeast(18f); target.textSize = size}
    button("A＋") {size = (size + 2).coerceAtMost(36f); target.textSize = size}
    button("双语") {bilingual = !bilingual; source.visibility = if (bilingual) View.VISIBLE else View.GONE}
    button("停止") {stopCapture?.invoke("已从悬浮字幕停止麦克风"); stopSelf()}
    root.addView(actions); panel = root; windowManager.addView(root, params)
  }
  fun update(sourceText: String, targetText: String, font: Float, both: Boolean) {
    handler.post {
      if (panel == null) return@post
      showLatestLines(source, sourceText.takeLast(300))
      showLatestLines(target, targetText.takeLast(500))
      if (font != requestedSize) {requestedSize = font; size = font.coerceIn(18f, 36f); target.textSize = size}
      if (requestedBilingual != both) {requestedBilingual = both; bilingual = both; source.visibility = if (both) View.VISIBLE else View.GONE}
    }
  }
  private fun showLatestLines(view: TextView, value: String) {
    if (view.text.toString() == value) return
    view.text = value
    view.post {
      val lines = view.layout ?: return@post
      val visibleHeight = view.height - view.compoundPaddingTop - view.compoundPaddingBottom
      view.scrollTo(0, (lines.height - visibleHeight).coerceAtLeast(0))
    }
  }
  companion object {
    private var active = java.lang.ref.WeakReference<SubtitleService>(null)
    var instance: SubtitleService?
      get() = active.get()
      set(value) { active = java.lang.ref.WeakReference(value) }
    var stopCapture: ((String) -> Unit)? = null
    var serviceEnded: (() -> Unit)? = null
  }
}
