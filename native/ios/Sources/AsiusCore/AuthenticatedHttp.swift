import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

// Bound streamed and decompressed responses before retaining them in memory.
final class BoundedServiceHttp: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private final class Transfer {
        let continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>
        var response: HTTPURLResponse?
        var data = Data()
        var failure: Error?
        init(_ continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>) { self.continuation = continuation }
    }
    private final class Cancellation: @unchecked Sendable {
        private let lock = NSLock()
        private var cancelled = false
        private var task: URLSessionDataTask?
        func start(_ task: URLSessionDataTask) {
            lock.lock(); defer { lock.unlock() }
            self.task = task
            if cancelled { task.cancel() } else { task.resume() }
        }
        func cancel() {
            lock.lock(); defer { lock.unlock() }
            cancelled = true; task?.cancel()
        }
    }
    private let configuration: URLSessionConfiguration
    private let limit: Int
    private let lock = NSLock()
    private var transfers: [Int: Transfer] = [:]
    private lazy var session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    init(configuration: URLSessionConfiguration = .ephemeral, limit: Int = 12 * 1024 * 1024) {
        self.configuration = configuration; self.limit = limit
        super.init()
        _ = session
    }
    // The owner calls this once. URLSession retains its delegate until invalidation.
    func invalidate() { session.invalidateAndCancel() }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let cancellation = Cancellation()
        return try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                let task = session.dataTask(with: request)
                lock.lock(); transfers[task.taskIdentifier] = Transfer(continuation); lock.unlock()
                cancellation.start(task)
            }
        }, onCancel: { cancellation.cancel() })
    }
    private func transfer(_ task: URLSessionTask) -> Transfer? {
        lock.lock(); defer { lock.unlock() }
        return transfers[task.taskIdentifier]
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let transfer = transfer(dataTask) else { completionHandler(.cancel); return }
        guard let response = response as? HTTPURLResponse else {
            transfer.failure = SessionError("Invalid HTTP response"); completionHandler(.cancel); return
        }
        guard response.expectedContentLength <= limit else {
            transfer.failure = SessionError("Service response is too large"); completionHandler(.cancel); return
        }
        transfer.response = response
        completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let transfer = transfer(dataTask), transfer.failure == nil else { return }
        guard data.count <= limit - transfer.data.count else {
            transfer.failure = SessionError("Service response is too large")
            transfer.data.removeAll(); dataTask.cancel(); return
        }
        transfer.data.append(data)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); let transfer = transfers.removeValue(forKey: task.taskIdentifier); lock.unlock()
        guard let transfer else { return }
        if let error = transfer.failure ?? error { transfer.continuation.resume(throwing: error) }
        else if let response = transfer.response { transfer.continuation.resume(returning: (transfer.data, response)) }
        else { transfer.continuation.resume(throwing: SessionError("Invalid HTTP response")) }
    }
}

@MainActor final class AuthenticatedHttp {
    private let identity: SessionCrypto
    private let storageOrigin: String
    private let apiOrigin: String
    private let http: BoundedServiceHttp
    init(identity: SessionCrypto, storageOrigin: String = "https://storage.asius.ai", apiOrigin: String = "https://api.asius.ai", configuration: URLSessionConfiguration = .ephemeral) {
        self.identity = identity
        self.storageOrigin = storageOrigin
        self.apiOrigin = apiOrigin
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 15
        configuration.timeoutIntervalForResource = 20
        http = BoundedServiceHttp(configuration: configuration)
    }
    deinit { http.invalidate() }
    func request(service: String, path: String, method: String, body: String?, navigationAuthorization: String? = nil, requestedStorageOrigin: String? = nil) async throws -> SessionObject {
        try require(path.hasPrefix("/") && !path.hasPrefix("//") && !path.contains("\\") && !path.contains("#") && !path.contains(where: { $0.isWhitespace }), "Invalid service path")
        try require((body?.utf8.count ?? 0) <= 1048576, "Request body is too large")
        let origin: String
        try require(requestedStorageOrigin == nil || service == "storage", "Only storage accepts a device server")
        try require(service != "storage" || !storageOrigin.isEmpty, "Storage is disabled. Use Bluetooth to access the device.")
        switch service {
        case "navigation": origin = apiOrigin
        case "storage": origin = try requestedStorageOrigin.map { try ServerUrls.normalize($0) } ?? storageOrigin
        default: throw SessionError("Unsupported service")
        }
        try require(!origin.isEmpty, service == "storage" ? "Storage is disabled. Use Bluetooth to access the device." : "Asius API is disabled. Use Bluetooth.")
        guard let url = URL(string: origin + path), url.absoluteString == origin + path else { throw SessionError("Invalid service URL") }
        try require(!url.path.split(separator: "/").contains { $0 == "." || $0 == ".." }, "Noncanonical service path")
        let allowed = service == "navigation" ? method == "GET" && url.path.hasPrefix("/v1/nav/")
            : ["GET", "POST", "PUT", "DELETE"].contains(method) && url.path.hasPrefix("/v1/")
        try require(allowed, "Unsupported authenticated operation")
        let authorization: String
        if service == "storage" {
            let iat = Int(Date().timeIntervalSince1970)
            let nonce = SymmetricKey(size: SymmetricKeySize(bitCount: 128)).withUnsafeBytes { Data($0) }
            var proof: SessionObject = [
                "scope": "asius-request-v1",
                "aud": origin,
                "identity": identity.publicKey,
                "signingKey": identity.signingPublicKey,
                "method": method,
                "path": path,
                "bodyHash": SessionCrypto.b64(Data(SHA256.hash(data: Data((body ?? "").utf8)))),
                "iat": iat,
                "exp": iat + 60,
                "nonce": SessionCrypto.b64(nonce),
            ]
            proof["signature"] = SessionCrypto.b64(try identity.sign(Data(json(proof).utf8)))
            authorization = "Asius " + SessionCrypto.b64(Data(try json(proof).utf8))
        } else {
            guard let navigationAuthorization, navigationAuthorization.utf8.count <= 16384,
                  navigationAuthorization.range(of: #"^Asius [A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else {
                throw SessionError("Navigation requires a device-signed request")
            }
            authorization = navigationAuthorization
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        if let body { request.httpBody = Data(body.utf8); request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        let (data, response) = try await http.data(for: request)
        var headers: [String: String] = [:]
        for name in ["content-type", "cache-control", "etag", "retry-after", "x-request-id"] { headers[name] = response.value(forHTTPHeaderField: name) }
        return ["status": response.statusCode, "headers": headers, "body": SessionCrypto.b64(data)]
    }
}
