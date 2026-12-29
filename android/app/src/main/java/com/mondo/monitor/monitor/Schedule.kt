package com.mondo.monitor.monitor

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.mondo.monitor.core.ApiException
import com.mondo.monitor.engine
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Starting and stopping background work. WorkManager is the safety net for when Android ends the service. */
object Schedule {
    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    fun start(ctx: Context) {
        startService(ctx)
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("sync", ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(online).build())
        media(ctx)
    }

    fun startService(ctx: Context) {
        // Android refuses this from the background at times; the next worker run or app start tries again.
        runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, MonitorService::class.java)) }
    }

    fun stop(ctx: Context) {
        ctx.stopService(Intent(ctx, MonitorService::class.java))
        WorkManager.getInstance(ctx).run { cancelUniqueWork("sync"); cancelUniqueWork("media") }
    }

    fun media(ctx: Context) {
        val s = ctx.engine.store
        if (s.consent?.gallery != true) return
        val net = Constraints.Builder().setRequiredNetworkType(if (s.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED).build()
        // The short delay lets a new photo finish saving and folds a burst into one run.
        WorkManager.getInstance(ctx).enqueueUniqueWork("media", ExistingWorkPolicy.APPEND_OR_REPLACE,
            OneTimeWorkRequestBuilder<MediaWorker>().setConstraints(net).setInitialDelay(5, TimeUnit.SECONDS)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build())
    }

    fun retryWithdrawal(ctx: Context) {
        WorkManager.getInstance(ctx).enqueueUniqueWork("withdraw", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS).build())
    }
}

class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val engine = applicationContext.engine
        return try {
            engine.flushWithdrawal()
            if (engine.store.consent != null) {
                Schedule.startService(applicationContext)
                // On a server with check-ins this is only the safety net for when Android held the service back.
                if (!engine.checksIn) {
                    engine.reportStatus()
                    engine.sync()
                } else if (engine.checkInDue()) {
                    engine.sync()
                    engine.reportStatus(engine.store.config.idleCheckInSec)
                }
                Schedule.media(applicationContext)
            }
            Result.success()
        } catch (_: IOException) {
            Result.retry()
        } catch (e: ApiException) {
            if (e.status >= 500) Result.retry() else Result.success()
        }
    }
}

class MediaWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result = try {
        applicationContext.engine.media.run()
        Result.success()
    } catch (_: IOException) {
        Result.retry()
    } catch (e: ApiException) {
        if (e.status >= 500 || e.code == "upload_incomplete") Result.retry() else Result.success()
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val engine = ctx.engine
        if (engine.store.consent == null) return
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) engine.event("boot")
        Schedule.start(ctx)
    }
}
