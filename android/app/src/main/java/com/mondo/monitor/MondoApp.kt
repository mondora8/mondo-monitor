package com.mondo.monitor

import android.app.Application
import android.content.Context
import com.mondo.monitor.core.Engine
import com.mondo.monitor.core.KeystoreVault

open class MondoApp : Application() {
    open val engine by lazy { Engine(this, KeystoreVault()) }
}

val Context.engine: Engine get() = (applicationContext as MondoApp).engine
