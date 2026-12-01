import Foundation

/// The API origin serves the relay, registration and navigation. Its relay uses the same host over WebSocket.
struct ServerUrls: Equatable {
    var api = "https://api.asius.ai"
    var storage = "https://storage.asius.ai"
    var relay: String { api.isEmpty ? "" : "wss://" + String(api.dropFirst("https://".count)) }
    var object: SessionObject { ["api": api, "storage": storage] }

    static func parse(_ value: SessionObject?) throws -> ServerUrls {
        // Selections saved before the API URL existed use the defaults. App identity stays unchanged.
        guard let value, value["api"] != nil else { return ServerUrls() }
        return try ServerUrls(api: normalize(value.string("api"), scheme: "https"),
                              storage: normalize(value.string("storage"), scheme: "https"))
    }
    static func normalize(_ value: String, scheme: String = "https") throws -> String {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return "" }
        try require(!text.contains { $0.isWhitespace || "\\?#".contains($0) }, "Invalid server URL")
        guard var url = URLComponents(string: text), url.scheme?.lowercased() == scheme,
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              ["", "/"].contains(url.percentEncodedPath), (-1...65535).contains(url.port ?? -1) else {
            throw SessionError("Invalid server URL")
        }
        url.scheme = scheme; url.host = host.lowercased(); url.percentEncodedPath = ""
        if url.port == 443 { url.port = nil }
        guard let result = url.string else { throw SessionError("Invalid server URL") }
        return result
    }
}
