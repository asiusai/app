import Foundation
import BigInt
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public typealias SessionObject = [String: Any]
public struct SessionError: LocalizedError, Equatable {
    public let message: String
    public init(_ message: String) { self.message = message }
    public var errorDescription: String? { message }
}
/** A JSON-RPC error from the device: the app matches on code (VamOS docs/agent.md), never on message. */
public struct DeviceRpcError: LocalizedError {
    public let code: Int?
    public let message: String
    public let data: Any?
    public var errorDescription: String? { message }
    static func from(_ value: Any?) -> DeviceRpcError {
        let error = value as? SessionObject
        return DeviceRpcError(code: error?["code"] as? Int, message: error?["message"] as? String ?? "Device method failed", data: error?["data"])
    }
}
func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw SessionError(message) }
}
func object(_ text: String) throws -> SessionObject {
    guard let result = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? SessionObject else {
        throw SessionError("Expected a JSON object")
    }
    return result
}
func json(_ value: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes, .fragmentsAllowed])
    guard let text = String(data: data, encoding: .utf8) else { throw SessionError("Invalid JSON text") }
    return text
}
extension Dictionary where Key == String, Value == Any {
    func string(_ key: String) throws -> String {
        guard let value = self[key] as? String else { throw SessionError("Missing \(key)") }
        return value
    }
}

/// Native signing identity. Private keys never cross the UI bridge.
public final class SessionCrypto {
    private static let alphabet = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")
    private let signing: PqCrypto.SigningKey
    private var root: Data
    public var signingPublicKey: String { Self.b64(signing.publicKey) }
    public let publicKey: String
    public var privateKey: String { Self.b64(root) }

    public init(seed: Data? = nil) throws {
        let root = seed ?? PqCrypto.randomRoot()
        let signing = try PqCrypto.SigningKey(root: root)
        self.root = root
        self.signing = signing
        publicKey = try PqCrypto.identity(signing.publicKey)

    }
    deinit { root.resetBytes(in: 0..<root.count) }
    public func sign(_ data: Data) throws -> Data { try signing.sign(data) }
    public static func verify(peer: String, publicKey: String, data: Data, signature: Data) throws -> Bool {
        try PqCrypto.verify(identity: peer, publicKey: unb64(publicKey), signature: signature, message: data)
    }
    public func token(_ claims: SessionObject, lifetime: Int, now: Int = Int(Date().timeIntervalSince1970)) throws -> String {
        var body = claims
        body["iat"] = now; body["nbf"] = now; body["exp"] = now + lifetime
        let header = Self.b64(Data(try json(["alg": "ML-DSA-65", "typ": "JWT", "key": signingPublicKey]).utf8))
        let message = header + "." + Self.b64(Data(try json(body).utf8))
        return message + "." + Self.b64(try sign(Data(message.utf8)))
    }
    public static func verifyToken(_ token: String, peer: String, now: TimeInterval = Date().timeIntervalSince1970) throws -> SessionObject {
        let parts = token.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        try require(parts.count == 3, "Invalid pairing token")
        let header = try object(String(decoding: unb64(parts[0]), as: UTF8.self))
        try require(header["alg"] as? String == "ML-DSA-65", "Invalid token algorithm")
        try require(try verify(peer: peer, publicKey: header.string("key"), data: Data((parts[0] + "." + parts[1]).utf8), signature: unb64(parts[2])), "Invalid pairing signature")
        let body = try object(String(decoding: unb64(parts[1]), as: UTF8.self))
        if body["type"] as? String == "pair" {
            let nonce = try body.string("jti")
            try require(body["to"] as? String == peer && (32...128).contains(nonce.count), "Invalid pairing invitation")
            return body // The issuer enforces monotonic expiry and single use.
        }
        guard let exp = body["exp"] as? Double, let nbf = body["nbf"] as? Double else { throw SessionError("Missing token expiry") }
        try require(exp.isFinite && nbf.isFinite && exp + 30 >= now && nbf - 30 <= now, "Pairing link expired")
        return body
    }
    public static func base58(_ bytes: Data) -> String {
        var number = BigUInt(bytes)
        var result = ""
        while number > 0 {
            let (quotient, remainder) = number.quotientAndRemainder(dividingBy: 58)
            result.append(alphabet[Int(remainder)]); number = quotient
        }
        return String(repeating: "1", count: max(0, 44 - result.count)) + String(result.reversed())
    }
    public static func unbase58(_ text: String) throws -> Data {
        try require(text.count == 44, "Invalid app key length")
        var number = BigUInt(0)
        for char in text {
            guard let digit = alphabet.firstIndex(of: char) else { throw SessionError("Invalid app key") }
            number = number * 58 + BigUInt(digit)
        }
        try require(number.bitWidth <= 256, "Invalid app key")
        let raw = number.serialize()
        return Data(repeating: 0, count: 32 - raw.count) + raw
    }
    public static func b64(_ data: Data) -> String { data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    public static func unb64(_ value: String) throws -> Data {
        let text = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let data = Data(base64Encoded: text + String(repeating: "=", count: (4 - text.count % 4) % 4)) else { throw SessionError("Invalid base64") }
        return data
    }
}
