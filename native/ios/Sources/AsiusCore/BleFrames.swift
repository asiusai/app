import Foundation

public enum BleFrames {
    public static let maximumMessage = 256 * 1024
    public static func encode(_ data: Data, frameBytes: Int, id: UInt16 = .random(in: .min ... .max)) throws -> [Data] {
        try require((7...180).contains(frameBytes) && data.count <= maximumMessage, "Invalid Bluetooth message size")
        let chunkSize = frameBytes - 6
        let count = max(1, (data.count + chunkSize - 1) / chunkSize)
        try require(count < 65536, "Bluetooth message has too many frames")
        return (0..<count).map { index in
            let flags = UInt8((index == 0 ? 1 : 0) | (index == count - 1 ? 2 : 0))
            let header: [UInt8] = [1, flags, UInt8(id >> 8), UInt8(id & 255), UInt8(index >> 8), UInt8(index & 255)]
            return Data(header) + data.dropFirst(index * chunkSize).prefix(chunkSize)
        }
    }
    public final class Assembler {
        private var id: Int?
        private var next = 0
        private var data = Data()
        public init() {}
        public func reset() { id = nil; next = 0; data.removeAll(keepingCapacity: true) }
        public func feed(_ frame: Data) throws -> Data? {
            do {
                let bytes = [UInt8](frame)
                try require(bytes.count >= 6 && bytes[0] == 1, "Invalid Bluetooth frame")
                let flags = bytes[1]
                try require(flags & 3 == flags, "Invalid Bluetooth frame flags")
                let message = Int(bytes[2]) * 256 + Int(bytes[3])
                let sequence = Int(bytes[4]) * 256 + Int(bytes[5])
                if flags & 1 != 0 { reset(); try require(sequence == 0, "Invalid first frame"); id = message }
                guard id != nil else { return nil } // A subscription can join during an existing message.
                try require(id == message && next == sequence, "Bluetooth frame sequence is not contiguous")
                try require(data.count + bytes.count - 6 <= BleFrames.maximumMessage, "Bluetooth message is too large")
                data.append(contentsOf: bytes.dropFirst(6)); next += 1
                if flags & 2 == 0 { return nil }
                let result = data; reset(); return result
            } catch { reset(); throw error }
        }
    }
}
