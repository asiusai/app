import Foundation

public enum BleFrames {
    public static let maximumMessage = 256 * 1024
    public static func encode(_ data: Data, frameBytes: Int, id: UInt16 = .random(in: .min ... .max)) throws -> [Data] {
        try require((7...180).contains(frameBytes) && data.count <= maximumMessage, "Invalid Bluetooth message size")
        let chunkSize = frameBytes - 6
        let count = max(1, (data.count + chunkSize - 1) / chunkSize)
        try require(count < 65536, "Bluetooth message has too many frames")
        let idHi = UInt8(id >> 8), idLo = UInt8(id & 255)
        let base = data.startIndex
        var frames: [Data] = []
        frames.reserveCapacity(count)
        for index in 0..<count {
            let start = index * chunkSize
            let length = min(chunkSize, data.count - start)
            let flags = UInt8((index == 0 ? 1 : 0) | (index == count - 1 ? 2 : 0))
            var frame = Data(capacity: 6 + length)
            frame.append(contentsOf: [1, flags, idHi, idLo, UInt8(index >> 8), UInt8(index & 255)])
            if length > 0 { frame.append(data[(base + start)..<(base + start + length)]) }
            frames.append(frame)
        }
        return frames
    }
    public final class Assembler {
        private var id: Int?
        private var next = 0
        private var data = Data()
        public init() {}
        public func reset() { id = nil; next = 0; data.removeAll(keepingCapacity: true) }
        public func feed(_ frame: Data) throws -> Data? {
            do {
                let count = frame.count
                let base = frame.startIndex
                try require(count >= 6 && frame[base] == 1, "Invalid Bluetooth frame")
                let flags = frame[base + 1]
                try require(flags & 3 == flags, "Invalid Bluetooth frame flags")
                let message = (Int(frame[base + 2]) << 8) | Int(frame[base + 3])
                let sequence = (Int(frame[base + 4]) << 8) | Int(frame[base + 5])
                if flags & 1 != 0 { reset(); try require(sequence == 0, "Invalid first frame"); id = message }
                guard id != nil else { return nil } // A subscription can join during an existing message.
                try require(id == message && next == sequence, "Bluetooth frame sequence is not contiguous")
                try require(data.count + count - 6 <= BleFrames.maximumMessage, "Bluetooth message is too large")
                if count > 6 { data.append(frame[(base + 6)..<(base + count)]) }
                next += 1
                if flags & 2 == 0 { return nil }
                let result = data; reset(); return result
            } catch { reset(); throw error }
        }
    }
}
