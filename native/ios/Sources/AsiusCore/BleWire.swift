import Foundation

/// Compact transport only. The session authenticates the unchanged full envelope.
public enum BleWire {
    private static let magic: UInt8 = 0xa7
    private static let maximum = 256 * 1024
    private static let types = ["hello", "welcome", "data"]
    public static func encode(_ text: String) throws -> Data {
        let outer = try object(text)
        if outer["type"] as? String == "hello", outer["v"] as? Int == Protocols.bluetooth { return Data(text.utf8) }
        try require(outer["type"] as? String == "peer", "Invalid Bluetooth packet")
        let value = try object(outer.string("payload"))
        guard let kind = types.firstIndex(of: try value.string("type")) else { throw SessionError("Invalid Bluetooth packet") }
        let from = try value.string("from"), to = try value.string("to")
        try require(value["v"] as? Int == Protocols.session && value["transport"] as? String == "bluetooth" && outer["from"] as? String == from && outer["to"] as? String == to, "Invalid Bluetooth context")
        var packet = Data([magic, UInt8(kind + 1)])
        packet.append(try SessionCrypto.unbase58(from)); packet.append(try SessionCrypto.unbase58(to))
        func add(_ field: String, _ size: Int? = nil) throws {
            let bytes = try SessionCrypto.unb64(value.string(field))
            try require(size.map { bytes.count == $0 } ?? (bytes.count >= 16), "Invalid Bluetooth field")
            packet.append(bytes)
        }
        if kind == 2 {
            try add("sid", 48)
            guard let counter = value["n"] as? Int, (1..<(1 << 20)).contains(counter) else { throw SessionError("Invalid Bluetooth counter") }
            packet.append(contentsOf: (0..<4).reversed().map { UInt8(truncatingIfNeeded: counter >> ($0 * 8)) })
            try add("ciphertext")
        } else {
            try add("nonce", 32); try add("kem", kind == 0 ? 1216 : 1120); try add("key", 1952)
            if kind == 1 { try add("hello", 48) }
            try add("sig", 3309)
        }
        try require(packet.count <= maximum, "Bluetooth packet is too large")
        return packet
    }
    public static func decode(_ packet: Data) throws -> String {
        try require(!packet.isEmpty && packet.count <= maximum, "Invalid Bluetooth packet")
        let bytes = [UInt8](packet)
        if bytes[0] != magic {
            guard let text = String(data: packet, encoding: .utf8) else { throw SessionError("Invalid Bluetooth text") }
            let value = try object(text)
            try require(value["type"] as? String == "hello" && value["v"] as? Int == Protocols.bluetooth, "Invalid Bluetooth greeting")
            return text
        }
        try require(bytes.count >= 2, "Truncated Bluetooth packet")
        let kind = Int(bytes[1]) - 1
        try require(types.indices.contains(kind), "Invalid Bluetooth packet type")
        var offset = 2
        func take(_ size: Int) throws -> Data {
            try require(size >= 0 && offset + size <= bytes.count, "Truncated Bluetooth packet")
            defer { offset += size }
            return Data(bytes[offset..<(offset + size)])
        }
        let from = SessionCrypto.base58(try take(32)), to = SessionCrypto.base58(try take(32))
        var value: SessionObject = ["v": Protocols.session, "type": types[kind], "from": from, "to": to, "transport": "bluetooth"]
        func read(_ field: String, _ size: Int) throws { value[field] = SessionCrypto.b64(try take(size)) }
        if kind == 2 {
            try read("sid", 48)
            let counter = try take(4).reduce(0) { ($0 << 8) | Int($1) }
            try require((1..<(1 << 20)).contains(counter) && bytes.count - offset >= 16, "Invalid Bluetooth counter")
            value["n"] = counter; try read("ciphertext", bytes.count - offset)
        } else {
            try read("nonce", 32); try read("kem", kind == 0 ? 1216 : 1120); try read("key", 1952)
            if kind == 1 { try read("hello", 48) }
            try read("sig", 3309)
        }
        try require(offset == bytes.count, "Trailing Bluetooth bytes")
        return try json(["type": "peer", "from": from, "to": to, "payload": json(value)])
    }
}
