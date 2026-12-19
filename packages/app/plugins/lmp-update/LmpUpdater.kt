package com.letmeplay.app
import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.os.Build
import android.os.Process
import androidx.core.app.NotificationCompat
import com.facebook.react.bridge.*
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class LmpUpdater(private val ctx: ReactApplicationContext): ReactContextBaseJavaModule(ctx) {
  override fun getName() = "LmpUpdater"
  private val busy = AtomicBoolean()
  @Volatile private var progressPercent = -1
  private class MeteredException : Exception("metered")

  private fun isForeground(): Boolean {
    return try {
      val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val info = am.runningAppProcesses?.firstOrNull { it.pid == Process.myPid() }
      info?.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    } catch (_: Exception) {
      true
    }
  }

  private fun openConnection(url: String, part: File): HttpURLConnection {
    val conn = URL(url).openConnection() as HttpURLConnection
    conn.instanceFollowRedirects = true
    conn.connectTimeout = 15000
    conn.readTimeout = 30000
    if (part.exists() && part.length() > 0) {
      conn.setRequestProperty("Range", "bytes=" + part.length() + "-")
    }
    return conn
  }

  private fun downloadOnce(url: String, part: File) {
    var conn = openConnection(url, part)
    try {
      var code = conn.responseCode
      if (code == 416 && part.exists()) {
        conn.disconnect()
        part.delete()
        conn = openConnection(url, part)
        code = conn.responseCode
      }
      require(code == 200 || code == 206) { "http_" + code }
      val append = code == 206 && part.exists() && part.length() > 0
      var existing = if (append) part.length() else 0L
      val total = if (code == 206) {
        val header = conn.getHeaderField("Content-Range") ?: ""
        val match = Regex("bytes\\s+\\d+-\\d+/(\\d+)").find(header)
        requireNotNull(match) { "content_range" }
        match.groupValues[1].toLong()
      } else {
        if (part.exists()) part.delete()
        existing = 0L
        conn.contentLengthLong
      }
      require(total in 1L..524288000L) { "size" }
      var written = existing
      var last = -1
      conn.inputStream.use { input ->
        FileOutputStream(part, append).use { out ->
          val buf = ByteArray(65536)
          while (true) {
            val n = input.read(buf)
            if (n < 0) break
            written += n
            require(written <= total) { "overflow" }
            out.write(buf, 0, n)
            val percent = (written * 100 / total).toInt()
            if (percent != last) {
              progressPercent = percent
              ctx.emitDeviceEvent("LmpUpdateProgress", percent)
              last = percent
            }
          }
        }
      }
      require(written == total) { "incomplete" }
    } finally {
      conn.disconnect()
    }
  }

  private fun downloadWithRetry(url: String, part: File) {
    var attempt = 0
    while (true) {
      try {
        downloadOnce(url, part)
        return
      } catch (e: Exception) {
        if (attempt >= 1) throw e
        attempt++
        try {
          Thread.sleep(1500)
        } catch (_: InterruptedException) {
          throw e
        }
      }
    }
  }

  private fun installIntent(uri: android.net.Uri): Intent {
    return Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
  }

  private fun openInstaller(uri: android.net.Uri) {
    val intent = installIntent(uri)
    if (isForeground()) {
      ctx.startActivity(intent)
      return
    }
    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val channelId = "lmp-update"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(
        NotificationChannel(channelId, "软件更新", NotificationManager.IMPORTANCE_HIGH)
      )
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
    val pending = PendingIntent.getActivity(ctx, 4711, intent, flags)
    val notification = NotificationCompat.Builder(ctx, channelId)
      .setSmallIcon(android.R.drawable.stat_sys_download_done)
      .setContentTitle("LMP 更新下载完成")
      .setContentText("点击安装新版本")
      .setContentIntent(pending)
      .setAutoCancel(true)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .build()
    nm.notify(4711, notification)
  }

  @ReactMethod fun getProgress(promise:Promise) { promise.resolve(progressPercent) }

  @ReactMethod fun install(version:String, sha:String, url:String, wifiOnly:Boolean, promise:Promise){
    if(!busy.compareAndSet(false,true)){promise.reject("busy","busy");return}
    progressPercent = -1
    Thread {
      try {
        require(Regex("[0-9]+[.][0-9]+[.][0-9]+").matches(version))
        require(url.startsWith("https://"))
        if(wifiOnly){
          val cm=ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
          if(cm.isActiveNetworkMetered) throw MeteredException()
        }
        val dir=File(ctx.cacheDir,"lmp-update").apply{mkdirs()}
        val part=File(dir,"update-" + sha.take(12) + ".part")
        val apk=File(dir,"update.apk")
        downloadWithRetry(url, part)
        val digest=MessageDigest.getInstance("SHA-256")
        part.inputStream().use { input ->
          val buf=ByteArray(65536)
          while(true){
            val n=input.read(buf)
            if(n<0)break
            digest.update(buf,0,n)
          }
        }
        if(digest.digest().joinToString(""){"%02x".format(it)}!=sha){
          part.delete()
          throw IllegalStateException("checksum")
        }
        if(apk.exists()) apk.delete()
        require(part.renameTo(apk)) { "rename" }
        val pm=ctx.packageManager
        val info=requireNotNull(pm.getPackageArchiveInfo(apk.path,64))
        val self=pm.getPackageInfo(ctx.packageName,64)
        require(info.packageName==ctx.packageName && info.versionName==version && info.longVersionCode>self.longVersionCode)
        require(!info.signatures.isNullOrEmpty() && info.signatures.contentEquals(self.signatures))
        val uri=androidx.core.content.FileProvider.getUriForFile(ctx,ctx.packageName+".lmpupdate",apk)
        openInstaller(uri)
        promise.resolve(true)
      } catch(e:MeteredException){promise.reject("metered","metered")} catch(e:Exception){promise.reject("install",e)} finally{busy.set(false)}
    }.start()
  }
}
