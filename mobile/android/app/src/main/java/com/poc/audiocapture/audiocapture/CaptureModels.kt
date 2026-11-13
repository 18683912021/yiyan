package com.poc.audiocapture.audiocapture

data class AudioFormatSpec(val sampleRate: Int, val channelCount: Int, val bitsPerSample: Int = 16)
