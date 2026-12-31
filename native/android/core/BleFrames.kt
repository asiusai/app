package ai.asius.app.core

import java.io.ByteArrayOutputStream
import java.security.SecureRandom

object BleFrames {
    const val MAX_MESSAGE = 256 * 1024
    private val random = SecureRandom()
    fun encode(bytes: ByteArray, frameBytes: Int, id: Int = random.nextInt(65536)): List<ByteArray> {
        require(frameBytes in 7..180 && bytes.size <= MAX_MESSAGE)
        val chunkSize = frameBytes - 6
        val count = if (bytes.isEmpty()) 1 else (bytes.size + chunkSize - 1) / chunkSize
        require(count < 65536)
        val idHi = ((id ushr 8) and 0xff).toByte()
        val idLo = (id and 0xff).toByte()
        val frames = ArrayList<ByteArray>(count)
        for (index in 0 until count) {
            val start = index * chunkSize
            val length = minOf(chunkSize, bytes.size - start)
            val flags = ((if (index == 0) 1 else 0) or (if (index == count - 1) 2 else 0)).toByte()
            val frame = ByteArray(6 + length)
            frame[0] = 1
            frame[1] = flags
            frame[2] = idHi
            frame[3] = idLo
            frame[4] = ((index ushr 8) and 0xff).toByte()
            frame[5] = (index and 0xff).toByte()
            if (length > 0) System.arraycopy(bytes, start, frame, 6, length)
            frames.add(frame)
        }
        return frames
    }
    class Assembler {
        private var id = -1
        private var next = 0
        private var data = ByteArrayOutputStream()
        fun reset() { id = -1; next = 0; data.reset() }
        fun feed(frame: ByteArray): ByteArray? {
            require(frame.size >= 6) { "Short Bluetooth frame" }
            require(frame[0].toInt() == 1) { "Unsupported Bluetooth version" }
            val flags = frame[1].toInt() and 255
            require(flags and 3 == flags)
            val message = ((frame[2].toInt() and 255) shl 8) or (frame[3].toInt() and 255)
            val sequence = ((frame[4].toInt() and 255) shl 8) or (frame[5].toInt() and 255)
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
