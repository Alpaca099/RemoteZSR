package com.letmeplay.app

import android.app.*
import android.net.*
import com.facebook.react.jstasks.*
import android.content.*
import android.os.*
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager

class LmpSyncPackage : ReactPackage {
  override fun createNativeModules(c: ReactApplicationContext): List<NativeModule> = listOf(LmpSync(c),LmpUpdater(c))
  override fun createViewManagers(c: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class LmpSync(private val c: ReactApplicationContext) : ReactContextBaseJavaModule(c) {
  override fun getName() = "LmpSync"
  @ReactMethod fun enable(active: Boolean) {
    if (active) LmpSyncService.context = java.lang.ref.WeakReference(c)
    val intent = Intent(c, LmpSyncService::class.java)
    try {
      if (!active) c.stopService(intent)
      else if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(intent)
      else c.startService(intent)
    } catch (_: IllegalStateException) { /* Retry when the activity is visible. */ }
      catch (_: SecurityException) { /* Background sync restricted. */ }
  }
}

class LmpSyncService : Service() {
  companion object { @Volatile var context: java.lang.ref.WeakReference<ReactApplicationContext>? = null }
  private val handler = Handler(Looper.getMainLooper())
  private fun signal(network: Boolean) {
    context?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent("LmpHeartbeat", network)
  }
  private val pulse = object : Runnable {
    override fun run() {
      signal(false)
      handler.postDelayed(this, 12000L)
    }
  }
  private val networks = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) { signal(true) }
  }
  private var syncTask: Pair<HeadlessJsTaskContext, Int>? = null
  override fun onCreate() {
    super.onCreate()
    handler.postDelayed(pulse, 12000L)
    runCatching { getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networks) }
  }
  override fun onDestroy() {
    syncTask?.let { (tasks, id) -> if (tasks.isTaskRunning(id)) tasks.finishTask(id) }
    syncTask = null
    handler.removeCallbacks(pulse)
    runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networks) }
    super.onDestroy()
  }
  override fun onBind(intent: Intent?) = null
  override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }
  override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
    val channel = "lmp-sync"
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(channel, "设备连接", NotificationManager.IMPORTANCE_LOW))
      Notification.Builder(this, channel)
    } else Notification.Builder(this)
    val tap = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val note = builder.setContentTitle("LMP 正在同步任务状态").setContentText("点击查看连接或断开电脑")
      .setSmallIcon(applicationInfo.icon).setContentIntent(tap).setOngoing(true).build()
    try { startForeground(228, note) } catch (_: RuntimeException) { stopSelf() }
    if (syncTask == null) context?.get()?.takeIf { it.hasActiveReactInstance() }?.let {
      val tasks = HeadlessJsTaskContext.getInstance(it)
      syncTask = tasks to tasks.startTask(HeadlessJsTaskConfig("LmpConnectedSync", Arguments.createMap(), 0L, true))
    }
    return START_NOT_STICKY
  }
}
