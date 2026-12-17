package com.letmeplay.app
import android.content.Intent
import com.facebook.react.bridge.*
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class LmpUpdater(private val ctx: ReactApplicationContext): ReactContextBaseJavaModule(ctx) {
  override fun getName() = "LmpUpdater"
  private val busy = AtomicBoolean()
  @ReactMethod fun install(version:String, sha:String, promise:Promise){
    if(!busy.compareAndSet(false,true)){promise.reject("busy","busy");return}
    Thread {
      try {
        require(Regex("[0-9]+[.][0-9]+[.][0-9]+").matches(version))
        val dir=File(ctx.cacheDir,"lmp-update").apply{mkdirs()}
        val apk=File(dir,"update.apk")
        val conn=java.net.URL("https://api.letmeplay.cn:8446/updates/android/LMP-Beta-$version-arm64.apk").openConnection() as java.net.HttpURLConnection
        conn.instanceFollowRedirects=false
        conn.connectTimeout=15000
        conn.readTimeout=30000
        val digest=MessageDigest.getInstance("SHA-256")
        try {
          require(conn.responseCode==200)
          val size=conn.contentLengthLong
          require(size in 1L..524288000L)
          conn.inputStream.use { input -> apk.outputStream().use { out ->
            val buf=ByteArray(65536)
            var total=0L
            var last=-1
            while(true){
              val n=input.read(buf)
              if(n<0)break
              total+=n
              require(total<=size)
              digest.update(buf,0,n)
              out.write(buf,0,n)
              val percent=(total*100/size).toInt()
              if(percent!=last){ctx.emitDeviceEvent("LmpUpdateProgress",percent);last=percent}
            }
            require(total==size)
          }}
        } finally {conn.disconnect()}
        require(digest.digest().joinToString(""){"%02x".format(it)}==sha)
        val pm=ctx.packageManager
        val info=requireNotNull(pm.getPackageArchiveInfo(apk.path,64))
        val self=pm.getPackageInfo(ctx.packageName,64)
        require(info.packageName==ctx.packageName && info.versionName==version && info.longVersionCode>self.longVersionCode)
        require(!info.signatures.isNullOrEmpty() && info.signatures.contentEquals(self.signatures))
        val uri=androidx.core.content.FileProvider.getUriForFile(ctx,ctx.packageName+".lmpupdate",apk)
        ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
        promise.resolve(true)
      } catch(e:Exception){promise.reject("install",e)} finally{busy.set(false)}
    }.start()
  }
}
