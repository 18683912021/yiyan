package com.poc.audiocapture.audiocapture

import okhttp3.*
import okio.ByteString.Companion.toByteString
import java.util.concurrent.TimeUnit

/** Bounded transport: stop microphone before a slow uplink can accumulate minutes of audio. */
class TranslationSocket(private val event: (String, String) -> Unit, private val interrupt: (String) -> Unit) {
  private val client = OkHttpClient.Builder().pingInterval(15, TimeUnit.SECONDS).connectTimeout(10, TimeUnit.SECONDS).build()
  @Volatile private var socket: WebSocket? = null
  @Volatile private var generation = 0L
  fun connect(url: String, token: String) {
    close(); val epoch = generation
    require(url.startsWith("wss://") || url.startsWith("ws://")) { "翻译连接地址无效" }
    val request = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
    socket = client.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) { if (epoch == generation) event("open", "") }
      override fun onMessage(webSocket: WebSocket, text: String) { if (epoch == generation) event("message", text) }
      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, reason) }
      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { if (epoch == generation) { socket = null; interrupt("翻译连接已关闭"); event("closed", "") } }
      override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) { if (epoch == generation) { socket = null; interrupt("网络中断，麦克风已关闭"); event("closed", "") } }
    })
  }
  fun text(value: String) { check(socket?.send(value) == true) { "翻译服务未连接" } }
  fun audio(bytes: ByteArray) {
    val current = socket ?: return
    if (current.queueSize() > 128 * 1024 || !current.send(bytes.toByteString())) {
      interrupt("网络较慢，已关闭麦克风，请重新连接后继续")
      close(); event("closed", "")
    }
  }
  fun close() { generation++; val old = socket; socket = null; old?.cancel() }
  fun shutdown() { close(); client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
}
