package com.poc.audiocapture.filepicker

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.bridge.Arguments

class FilePickerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "FilePicker"

    private var pickPromise: Promise? = null
    private val PICK_PDF = 9001
    private val PICK_DOC = 9002

    private val activityEventListener = object : BaseActivityEventListener() {
        override fun onActivityResult(
            activity: Activity, requestCode: Int, resultCode: Int, data: Intent?
        ) {
            if (requestCode != PICK_PDF && requestCode != PICK_DOC) return
            val promise = pickPromise ?: return
            pickPromise = null

            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                promise.resolve(null)
                return
            }

            if (requestCode != PICK_PDF && requestCode != PICK_DOC) return

            val uri = data.data!!
            Thread({
            try {
                val contentResolver = reactApplicationContext.contentResolver
                val mimeType = contentResolver.getType(uri) ?: "application/octet-stream"
                // 从 content resolver 获取真实文件名
                var originalName = "file"
                contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) {
                            originalName = cursor.getString(idx) ?: "file"
                        }
                    }
                }
                val directory = java.io.File(reactApplicationContext.cacheDir, "imports").apply { mkdirs() }
                directory.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000 }?.forEach { it.delete() }
                originalName = originalName.replace('\\', '/').substringAfterLast('/').take(180)
                val destFile = java.io.File(directory, java.util.UUID.randomUUID().toString())

                contentResolver.openInputStream(uri)?.use { input ->
                    destFile.outputStream().use { output ->
                        val buffer = ByteArray(65536)
                        var total = 0L
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            if (total > 100L * 1024 * 1024) { destFile.delete(); throw IllegalArgumentException("文件超过 100 MB") }
                            output.write(buffer, 0, count)
                        }
                    }
                }

                check(destFile.exists()) { "文件无法读取，请重新选择" }
                val result: WritableMap = Arguments.createMap().apply {
                    putString("uri", "file://${destFile.absolutePath}")
                    putString("name", originalName)
                    putString("type", mimeType)
                    putInt("size", destFile.length().toInt())
                }
                promise.resolve(result)
            } catch (e: Exception) {
                promise.reject("FILE_ERROR", e.message ?: "读取文件失败")
            }
            }, "yiyan-file-import").start()
        }
    }

    init {
        reactApplicationContext.addActivityEventListener(activityEventListener)
    }

    @ReactMethod
    fun pickPDF(promise: Promise) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "无法启动文件选择器")
            return
        }
        if (pickPromise != null) { promise.reject("BUSY", "文件选择器已开启"); return }
        pickPromise = promise
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/pdf"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
        }
        activity.startActivityForResult(intent, PICK_PDF)
    }

    @ReactMethod
    fun pickDocument(mimeTypes: com.facebook.react.bridge.ReadableArray, promise: Promise) {
        val activity = currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "无法启动文件选择器")
            return
        }
        if (pickPromise != null) { promise.reject("BUSY", "文件选择器已开启"); return }
        pickPromise = promise
        val types = Array(mimeTypes.size()) { mimeTypes.getString(it) }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            if (types.size == 1) {
                type = types[0]
            } else {
                type = "*/*"
                putExtra(Intent.EXTRA_MIME_TYPES, types)
            }
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
        }
        activity.startActivityForResult(intent, PICK_DOC)
    }
}
