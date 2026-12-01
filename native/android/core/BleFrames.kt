package ai.asius.app.core

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.SecureRandom

object BleFrames {
    const val MAX_MESSAGE = 256 * 1024
    fun encode(bytes: ByteArray, frameBytes: Int, id: Int = SecureRandom().nextInt(65536)): List<ByteArray> {
        require(frameBytes in 7..180 && bytes.size <= MAX_MESSAGE)
        val chunks = bytes.toList().chunked(frameBytes - 6).ifEmpty { listOf(emptyList()) }
        require(chunks.size < 65536)
        return chunks.mapIndexed { index, chunk ->
            ByteBuffer.allocate(6 + chunk.size).put(1).put(((if (index == 0) 1 else 0) or (if (index == chunks.lastIndex) 2 else 0)).toByte()).putShort(id.toShort()).putShort(index.toShort()).put(chunk.toByteArray()).array()
        }
    }
    class Assembler {
        private var id = -1
        private var next = 0
        private var data = ByteArrayOutputStream()
        fun reset() { id = -1; next = 0; data.reset() }
        fun feed(frame: ByteArray): ByteArray? {
            require(frame.size >= 6) { "Short Bluetooth frame" }
            val input = ByteBuffer.wrap(frame)
            require(input.get().toInt() == 1) { "Unsupported Bluetooth version" }
            val flags = input.get().toInt() and 255
            require(flags and 3 == flags)
            val message = input.short.toInt() and 65535
            val sequence = input.short.toInt() and 65535
            if (flags and 1 != 0) { reset(); require(sequence == 0); id = message }
            if (id == -1) return null // A new subscription can join halfway through a message.
            if (id != message || next != sequence) { reset(); error("Bluetooth frame sequence is not contiguous") }
            if (data.size() + frame.size - 6 > MAX_MESSAGE) { reset(); error("Bluetooth message is too large") }
            data.write(frame, 6, frame.size - 6); next++
            if (flags and 2 == 0) return null
            return data.toByteArray().also { reset() }
        }
    }
}
