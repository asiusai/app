import Foundation
import CZlib
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Verifies a complete device revision before making any route visible.
public struct DeviceNavigationRoute {
    public let points: [NavigationPoint]
    public let distance: Double
    public let duration: Double
    public static let maximumBytes = 8 * 1024 * 1024

    @MainActor public static func read(revision: String, request: (Int) async throws -> SessionObject) async throws -> DeviceNavigationRoute {
        try require(revision.count == 64 && revision.allSatisfy { "0123456789abcdef".contains($0) }, "Invalid route revision")
        var data = Data(); var total: Int?
        while true {
            try Task.checkCancellation()
            let part = try await request(data.count)
            try Task.checkCancellation()
            guard let size = part["total"] as? Int, (1...maximumBytes).contains(size),
                  let encoded = part["chunk"] as? String, encoded.count <= 4096,
                  let bytes = Data(base64Encoded: encoded), !bytes.isEmpty, bytes.count <= 3072,
                  let done = part["done"] as? Bool,
                  part["revision"] as? String == revision, part["offset"] as? Int == data.count,
                  part["nextOffset"] as? Int == data.count + bytes.count,
                  data.count + bytes.count <= size, done == (data.count + bytes.count == size),
                  total == nil || total == size, done || bytes.count == 3072 else { throw SessionError("Device route changed during transfer") }
            total = size; data.append(bytes)
            if done { break }
        }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        try require(digest == revision, "Device route integrity check failed")
        return try decode(unzip(data))
    }

    static func decode(_ data: Data) throws -> DeviceNavigationRoute {
        guard let route = try JSONSerialization.jsonObject(with: data) as? SessionObject,
              let geometry = route["geometry"] as? SessionObject,
              let coordinates = geometry["coordinates"] as? [[Double]], (2...100000).contains(coordinates.count),
              let distance = route["distance"] as? Double, distance.isFinite, distance >= 0,
              let duration = route["duration"] as? Double, duration.isFinite, duration >= 0 else { throw SessionError("Invalid device route") }
        let points = coordinates.compactMap { pair -> NavigationPoint? in
            guard pair.count >= 2 else { return nil }
            return NavigationPoint(["longitude": pair[0], "latitude": pair[1]])
        }
        try require(points.count == coordinates.count, "Invalid route coordinates")
        return DeviceNavigationRoute(points: points, distance: distance, duration: duration)
    }
    static func unzip(_ data: Data) throws -> Data {
        var stream = z_stream()
        try require(inflateInit2_(&stream, 15 + 16, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK, "Could not read compressed route")
        defer { inflateEnd(&stream) }
        return try data.withUnsafeBytes { input in
            stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
            stream.avail_in = uInt(input.count)
            var result = Data()
            var buffer = [UInt8](repeating: 0, count: 16384)
            var status = Z_OK
            repeat {
                status = buffer.withUnsafeMutableBufferPointer { out in
                    stream.next_out = out.baseAddress; stream.avail_out = uInt(out.count)
                    return inflate(&stream, Z_NO_FLUSH)
                }
                try require(status == Z_OK || status == Z_STREAM_END, "Invalid compressed route")
                let produced = buffer.count - Int(stream.avail_out)
                try require(result.count + produced <= maximumBytes, "Device route is too large")
                result.append(contentsOf: buffer.prefix(produced))
                try require(status == Z_STREAM_END || produced > 0, "Incomplete compressed route")
            } while status != Z_STREAM_END
            try require(stream.avail_in == 0, "Unexpected data after device route")
            return result
        }
    }
}
