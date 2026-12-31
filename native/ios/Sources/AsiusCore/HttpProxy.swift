import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import CZlib
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Fetches device-requested HTTPS requests without depending on the WebView.
@MainActor final class HttpProxy {
    private let call: (String, String, SessionObject) async throws -> SessionObject
    private let fetch: (String, String, [String: String], Data?) async throws -> (Int, Data)
    private var attempts: [String: Double] = [:]
    private var running = Set<String>()
    nonisolated static let maximumBytes = 8 * 1024 * 1024
    static let allowedMethods: Set<String> = ["GET", "POST", "PUT", "DELETE"]
    private static func validId(_ id: String) -> Bool { id.count == 32 && id.allSatisfy { "0123456789abcdef".contains($0) } }
    static func validUrl(_ value: String) -> Bool {
        guard value.utf8.count <= 4096, let parsed = URL(string: value) else { return false }
        return parsed.scheme?.lowercased() == "https" && !(parsed.host ?? "").isEmpty
    }
    init(call: @escaping (String, String, SessionObject) async throws -> SessionObject,
         fetch: @escaping (String, String, [String: String], Data?) async throws -> (Int, Data) = HttpProxy.defaultFetch) {
        self.call = call; self.fetch = fetch
    }
    nonisolated static func defaultFetch(method: String, url: String, headers: [String: String], body: Data?) async throws -> (Int, Data) {
        guard let parsed = URL(string: url), parsed.scheme?.lowercased() == "https" else { throw SessionError("Unsupported proxy URL") }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 20
        let http = BoundedServiceHttp(configuration: config, limit: maximumBytes)
        defer { http.invalidate() }
        var request = URLRequest(url: parsed)
        request.httpMethod = method
        request.timeoutInterval = 20
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if let body { request.httpBody = body }
        let (data, response) = try await http.data(for: request)
        guard !(300...399).contains(response.statusCode) else { throw SessionError("Proxy redirects are not allowed") }
        return (response.statusCode, data)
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
        let claim = try await call(peer, "claimHttpRequest", ["requestId": id])
        guard claim["accepted"] as? Bool == true, let lease = claim["lease"] as? String, Self.validId(lease) else { throw SessionError("Request already claimed") }
        do {
            let method = try claim.string("method")
            try require(Self.allowedMethods.contains(method), "Unsupported proxy method")
            let url = try claim.string("url")
            try require(Self.validUrl(url), "Unsupported proxy URL")
            let headers = (claim["headers"] as? [String: String]) ?? [:]
            let body: Data? = try (claim["body"] as? String).map { try SessionCrypto.unb64($0) }
            let (status, data) = try await fetch(method, url, headers, body)
            try require((200...599).contains(status), "Invalid proxy response")
            try require(data.count <= Self.maximumBytes, "Proxy response is too large")
            let packed = try await Task.detached { try Self.gzip(data) }.value
            try require(packed.count <= Self.maximumBytes, "Proxy response is too large")
            let digest = SHA256.hash(data: packed).map { String(format: "%02x", $0) }.joined()
            for offset in stride(from: 0, to: packed.count, by: 3072) {
                let end = min(offset + 3072, packed.count)
                let reply = try await call(peer, "sendHttpResponse", ["requestId": id, "lease": lease, "status": status,
                    "total": packed.count, "digest": digest, "offset": offset, "chunk": packed.subdata(in: offset..<end).base64EncodedString()])
                try require(reply["nextOffset"] as? Int == end && reply["done"] as? Bool == (end == packed.count), "Invalid proxy transfer")
            }
        } catch {
            _ = try? await call(peer, "sendHttpResponse", ["requestId": id, "lease": lease, "cancel": true])
            throw error
        }
    }
    nonisolated static func gzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        try require(deflateInit2_(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY,
                                 ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK, "Could not compress proxy response")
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
                try require(status == Z_OK || status == Z_STREAM_END, "Could not compress proxy response")
                result.append(contentsOf: buffer.prefix(buffer.count - Int(stream.avail_out)))
            } while status != Z_STREAM_END
            return result
        }
    }
}
