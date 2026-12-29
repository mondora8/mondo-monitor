package com.mondo.monitor.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import com.mondo.monitor.R

private val Light = lightColorScheme(
    primary = Color(0xFF0B6E69), onPrimary = Color.White, primaryContainer = Color(0xFFCFE6E2), onPrimaryContainer = Color(0xFF0E2A2F),
    background = Color(0xFFEEF2F1), onBackground = Color(0xFF10262B), surface = Color.White, onSurface = Color(0xFF10262B),
    surfaceVariant = Color(0xFFE4EBE9), onSurfaceVariant = Color(0xFF51666A), outline = Color(0xFF7B8E90), outlineVariant = Color(0xFFD6DFDD),
    surfaceContainerHigh = Color.White, surfaceContainerHighest = Color(0xFFE4EBE9), error = Color(0xFFB3372A), onError = Color.White,
)
private val Dark = darkColorScheme(
    primary = Color(0xFF4FB8AB), onPrimary = Color(0xFF06201E), primaryContainer = Color(0xFF1B3F40), onPrimaryContainer = Color(0xFFE8F0EE),
    background = Color(0xFF0B1A1D), onBackground = Color(0xFFE8F0EE), surface = Color(0xFF12262A), onSurface = Color(0xFFE8F0EE),
    surfaceVariant = Color(0xFF1B3336), onSurfaceVariant = Color(0xFF9DB3B2), outline = Color(0xFF6E8583), outlineVariant = Color(0xFF26403F),
    surfaceContainerHigh = Color(0xFF12262A), surfaceContainerHighest = Color(0xFF1B3336), error = Color(0xFFF08A7C), onError = Color(0xFF2B0906),
)

val ColorScheme.good get() = if (primary == Light.primary) Color(0xFF1B7A43) else Color(0xFF5CC98A)
val ColorScheme.warn get() = if (primary == Light.primary) Color(0xFF935700) else Color(0xFFE5AD55)

@OptIn(ExperimentalTextApi::class)
private val Grotesk = FontFamily(listOf(400, 500, 600, 700).map {
    Font(R.font.schibsted_grotesk, FontWeight(it), variationSettings = FontVariation.Settings(FontVariation.weight(it)))
})
private fun TextStyle.ours(w: FontWeight? = null) = copy(fontFamily = Grotesk, fontWeight = w ?: fontWeight, letterSpacing = androidx.compose.ui.unit.TextUnit.Unspecified)
private val Type = Typography().run {
    copy(
        headlineMedium = headlineMedium.ours(FontWeight.SemiBold), headlineSmall = headlineSmall.ours(FontWeight.SemiBold),
        titleLarge = titleLarge.ours(FontWeight.SemiBold), titleMedium = titleMedium.ours(FontWeight.SemiBold), titleSmall = titleSmall.ours(FontWeight.SemiBold),
        bodyLarge = bodyLarge.ours(), bodyMedium = bodyMedium.ours(), bodySmall = bodySmall.ours(),
        labelLarge = labelLarge.ours(FontWeight.SemiBold), labelMedium = labelMedium.ours(), labelSmall = labelSmall.ours(),
    )
}

@Composable
fun MondoTheme(content: @Composable () -> Unit) =
    MaterialTheme(if (isSystemInDarkTheme()) Dark else Light, typography = Type, content = content)
