import Foundation
import CZlib
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Fetches device-requested search and directions without depending on the WebView.
@MainActor final class NavigationProxy {
    private let call: (String, String, SessionObject) async throws -> SessionObject
    private let fetch: (String, String) async throws -> SessionObject
    private var attempts: [String: Double] = [:]
    private var running = Set<String>()
    static let maximumBytes = 8 * 1024 * 1024
    private static func validId(_ id: String) -> Bool { id.count == 32 && id.allSatisfy { "0123456789abcdef".contains($0) } }
    static func validPath(_ path: String) -> Bool {
        path.utf8.count <= 4096 && path.range(of: #"^/v1/nav/(?:search/searchbox/v1/(?:suggest|retrieve/[a-zA-Z0-9._%=-]{1,512})|directions/v5/mapbox/driving-traffic/[-0-9.,;]+)\?[^\s#\\]*$"#, options: .regularExpression) != nil
    }
    init(call: @escaping (String, String, SessionObject) async throws -> SessionObject, fetch: @escaping (String, String) async throws -> SessionObject) {
        self.call = call; self.fetch = fetch
    }
    func update(peer: String, requests: Any?) {
        guard let requests = requests as? [String] else { return }
        let now = ProcessInfo.processInfo.systemUptime
        attempts = attempts.filter { $0.value > now }
        for id in requests.prefix(4) {
            let key = "\(peer):\(id)"
            guard Self.validId(id), !running.contains(key), attempts[key] == nil, running.count < 4, attempts.count < 128 else { continue }
            running.insert(key); attempts[key] = now + 100
            Task {
                defer { running.remove(key) }
                do { try await forward(peer: peer, id: id) }
                catch { attempts[key] = ProcessInfo.processInfo.systemUptime + 10 }
            }
        }
    }
    private func forward(peer: String, id: String) async throws {
        let claim = try await call(peer, "claimNavigationRequest", ["requestId": id])
        guard claim["accepted"] as? Bool == true, let lease = claim["lease"] as? String, Self.validId(lease) else { throw SessionError("Request already claimed") }
        do {
            let path = try claim.string("path")
            try require(Self.validPath(path), "Unsupported navigation request")
            let authorization = try claim.string("authorization")
            try require(authorization.utf8.count <= 16384 && authorization.range(of: #"^Bearer [A-Za-z0-9_.-]+$"#, options: .regularExpression) != nil, "Invalid navigation proof")
            let response = try await fetch(path, authorization)
            guard let status = response["status"] as? Int, (200...599).contains(status) else { throw SessionError("Invalid navigation response") }
            let data = try SessionCrypto.unb64(response.string("body"))
            try require(data.count <= Self.maximumBytes, "Navigation response is too large")
            let packed = try await Task.detached { try Self.gzip(data) }.value
            try require(packed.count <= Self.maximumBytes, "Navigation response is too large")
            let digest = SHA256.hash(data: packed).map { String(format: "%02x", $0) }.joined()
            for offset in stride(from: 0, to: packed.count, by: 3072) {
                let end = min(offset + 3072, packed.count)
                let reply = try await call(peer, "writeNavigationResponse", ["requestId": id, "lease": lease, "status": status,
                    "total": packed.count, "digest": digest, "offset": offset, "chunk": packed.subdata(in: offset..<end).base64EncodedString()])
                try require(reply["nextOffset"] as? Int == end && reply["done"] as? Bool == (end == packed.count), "Invalid navigation transfer")
            }
        } catch {
            _ = try? await call(peer, "releaseNavigationRequest", ["requestId": id, "lease": lease])
            throw error
        }
    }
    nonisolated static func gzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        try require(deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY,
                                 ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK, "Could not compress navigation response")
        defer { deflateEnd(&stream) }
        return try data.withUnsafeBytes { input in
            stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(input.count)
            var result = Data()
            var buffer = [UInt8](repeating: 0, count: 16384)
            var status = Z_OK
            repeat {
                status = buffer.withUnsafeMutableBufferPointer { out in
                    stream.next_out = out.baseAddress; stream.avail_out = uInt(out.count)
                    return deflate(&stream, Z_FINISH)
                }
                try require(status == Z_OK || status == Z_STREAM_END, "Could not compress navigation response")
                result.append(contentsOf: buffer.prefix(buffer.count - Int(stream.avail_out)))
            } while status != Z_STREAM_END
            return result
        }
    }
}
