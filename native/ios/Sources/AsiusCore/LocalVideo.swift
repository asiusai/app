import Foundation

/// Wi-Fi credentials arrive only through the authenticated device session.
public struct LocalVideoWifiRequest {
    public let ssid: String
    public let password: String
    public let session: String
    public init(ssid: String, password: String, session: String) throws {
        guard ssid.hasPrefix("Asius-Live-"), (12...32).contains(ssid.utf8.count),
              ssid.utf8.allSatisfy({ (32...126).contains($0) }),
              (8...63).contains(password.utf8.count), password.utf8.allSatisfy({ (32...126).contains($0) }),
              !session.isEmpty, session.utf8.count <= 128,
              session.utf8.allSatisfy({ (33...126).contains($0) }) else {
            throw SessionError("Invalid device Wi-Fi configuration")
        }
        self.ssid = ssid; self.password = password; self.session = session
    }
}

/// Route only device-local UDP candidates. Keep DTLS fingerprints and ICE credentials unchanged.
public struct LocalVideoAnswer {
    public let ports: [UInt16]
    private let lines: [String]
    private let candidates: [Int: UInt16]
    public init(sdp: String) throws {
        guard !sdp.isEmpty, sdp.utf8.count <= 65_536, !sdp.contains("\0"),
              !sdp.replacingOccurrences(of: "\r\n", with: "").contains(where: { $0 == "\r" || $0 == "\n" }) else {
            throw SessionError("Invalid local video answer")
        }
        var lines: [String] = [], candidates: [Int: UInt16] = [:], ports: [UInt16] = []
        for line in sdp.components(separatedBy: "\r\n") {
            if line.hasPrefix("a=candidate:") {
                let parts = line.split(separator: " ").map(String.init)
                guard parts.count >= 8, parts[1] == "1", parts[2].lowercased() == "udp",
                      parts[4] == "192.168.43.1", parts[6] == "typ", parts[7] == "host" else { continue }
                guard let port = UInt16(parts[5]), port >= 1024 else { throw SessionError("Invalid local video port") }
                if !ports.contains(port) { ports.append(port) }
                guard ports.count <= 4 else { throw SessionError("Too many local video ports") }
                candidates[lines.count] = port
            }
            lines.append(line)
        }
        guard !ports.isEmpty else { throw SessionError("Device did not offer a local video connection") }
        self.lines = lines; self.candidates = candidates; self.ports = ports
    }
    public func routed(to forwards: [UInt16: UInt16]) throws -> String {
        try lines.enumerated().map { index, line in
            guard let port = candidates[index] else { return line }
            guard let local = forwards[port], local > 0 else { throw SessionError("Local video routing is incomplete") }
            var parts = line.split(separator: " ").map(String.init)
            parts[4] = "127.0.0.1"; parts[5] = String(local)
            return parts.joined(separator: " ")
        }.joined(separator: "\r\n")
    }
}
