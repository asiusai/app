#if canImport(Network)
import Darwin
import Foundation
import Network

/// A bounded UDP forwarder. WebRTC still authenticates and encrypts media end to end.
/// Uses BSD UDP sockets bound directly to the device-hotspot interface (`IP_BOUND_IF`)
/// because iOS Network.framework marks Wi-Fi hotspots without a default gateway as
/// `unsatisfied (No network route)` even while the direct `192.168.43.0/24` route is up.
public final class LocalVideoDatagrams: @unchecked Sendable {
    private let queue = DispatchQueue(label: "ai.asius.local-video")
    private let remoteHost: String
    private let remotePort: UInt16
    private let requireWifi: Bool
    private var localFd: Int32 = -1
    private var remoteFd: Int32 = -1
    private var localSource: DispatchSourceRead?
    private var remoteSource: DispatchSourceRead?
    private var peerAddr = sockaddr_in()
    private var hasPeer = false
    private var closed = false
    private var started = false
    private var recvBuffer = [UInt8](repeating: 0, count: 65_536)
    private let onFailure: @Sendable (String) -> Void

    public convenience init(port: UInt16, onFailure: @escaping @Sendable (String) -> Void) throws {
        guard port >= 1024 else { throw SessionError("Invalid local video port") }
        try self.init(endpoint: .hostPort(host: "192.168.43.1", port: NWEndpoint.Port(rawValue: port)!), interface: .wifi, onFailure: onFailure)
    }

    // The test target can use a loopback UDP peer without a physical Wi-Fi interface.
    init(endpoint: NWEndpoint, interface: NWInterface.InterfaceType?, onFailure: @escaping @Sendable (String) -> Void) throws {
        guard case let .hostPort(host, port) = endpoint else { throw SessionError("Invalid local video endpoint") }
        self.remoteHost = "\(host)"
        self.remotePort = port.rawValue
        self.requireWifi = interface == .wifi
        self.onFailure = onFailure
    }

    public func start() async throws -> UInt16 {
        try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                queue.async { [self] in
                    guard !closed, !started else {
                        continuation.resume(throwing: SessionError("Local video closed"))
                        return
                    }
                    started = true
                    do {
                        let port = try openSockets()
                        continuation.resume(returning: port)
                    } catch {
                        stop()
                        continuation.resume(throwing: error)
                    }
                }
            }
        }, onCancel: { self.close() })
    }

    private func openSockets() throws -> UInt16 {
        let lfd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard lfd >= 0 else { throw SessionError("Local video socket failed. Try again.") }
        let rfd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard rfd >= 0 else {
            Darwin.close(lfd)
            throw SessionError("Local video socket failed. Try again.")
        }
        localFd = lfd
        remoteFd = rfd

        for fd in [lfd, rfd] {
            var bufSize: Int32 = 1024 * 1024
            _ = setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &bufSize, socklen_t(MemoryLayout<Int32>.size))
            _ = setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &bufSize, socklen_t(MemoryLayout<Int32>.size))
            var noSigPipe: Int32 = 1
            _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
            let flags = fcntl(fd, F_GETFL, 0)
            _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)
        }

        // Bind local loopback socket to 127.0.0.1:0 for WKWebView WebRTC ICE.
        var localAddr = sockaddr_in()
        localAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        localAddr.sin_family = sa_family_t(AF_INET)
        localAddr.sin_port = 0
        guard inet_pton(AF_INET, "127.0.0.1", &localAddr.sin_addr) == 1 else {
            throw SessionError("Local video socket failed. Try again.")
        }
        let bindLocalOk = withUnsafePointer(to: &localAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(lfd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
        guard bindLocalOk else { throw SessionError("Local video socket failed. Try again.") }

        var boundAddr = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameOk = withUnsafeMutablePointer(to: &boundAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(lfd, $0, &boundLen) == 0
            }
        }
        guard nameOk else { throw SessionError("Local video socket failed. Try again.") }
        let assignedPort = UInt16(bigEndian: boundAddr.sin_port)

        // Scope remote socket directly to the accessory Wi-Fi interface (192.168.43.x).
        if requireWifi {
            guard let wifi = Self.accessoryWifiInterface() else {
                throw SessionError("Device Wi-Fi is unavailable. Check Wi-Fi and Local Network permission, then retry.")
            }
            var ifIndex = UInt32(if_nametoindex(wifi.name))
            guard ifIndex != 0 else {
                throw SessionError("Device Wi-Fi interface is unavailable. Try again.")
            }
            _ = setsockopt(rfd, IPPROTO_IP, IP_BOUND_IF, &ifIndex, socklen_t(MemoryLayout<UInt32>.size))
            var wifiAddr = sockaddr_in()
            wifiAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            wifiAddr.sin_family = sa_family_t(AF_INET)
            wifiAddr.sin_port = 0
            if inet_pton(AF_INET, wifi.address, &wifiAddr.sin_addr) == 1 {
                _ = withUnsafePointer(to: &wifiAddr) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.bind(rfd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                    }
                }
            }
        }

        var remoteAddr = sockaddr_in()
        remoteAddr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        remoteAddr.sin_family = sa_family_t(AF_INET)
        remoteAddr.sin_port = remotePort.bigEndian
        guard inet_pton(AF_INET, remoteHost, &remoteAddr.sin_addr) == 1 else {
            throw SessionError("Invalid local video address")
        }
        let connectOk = withUnsafePointer(to: &remoteAddr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(rfd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
        guard connectOk else {
            throw SessionError("Cannot reach device Wi-Fi. Allow Local Network access in iOS Settings and check your VPN.")
        }

        let lSource = DispatchSource.makeReadSource(fileDescriptor: lfd, queue: queue)
        lSource.setEventHandler { [weak self] in self?.drainLocal() }
        lSource.setCancelHandler { Darwin.close(lfd) }
        localSource = lSource

        let rSource = DispatchSource.makeReadSource(fileDescriptor: rfd, queue: queue)
        rSource.setEventHandler { [weak self] in self?.drainRemote() }
        rSource.setCancelHandler { Darwin.close(rfd) }
        remoteSource = rSource

        lSource.resume()
        rSource.resume()
        return assignedPort
    }

    private func drainLocal() {
        guard !closed, localFd >= 0, remoteFd >= 0 else { return }
        let capacity = recvBuffer.count
        while !closed {
            var from = sockaddr_in()
            var fromLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = recvBuffer.withUnsafeMutableBytes { buf in
                withUnsafeMutablePointer(to: &from) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        recvfrom(localFd, buf.baseAddress, capacity, 0, $0, &fromLen)
                    }
                }
            }
            if n <= 0 { break }
            peerAddr = from
            hasPeer = true
            _ = recvBuffer.withUnsafeBytes { buf in
                Darwin.send(remoteFd, buf.baseAddress, n, 0)
            }
        }
    }

    private func drainRemote() {
        guard !closed, localFd >= 0, remoteFd >= 0 else { return }
        let capacity = recvBuffer.count
        while !closed {
            let n = recvBuffer.withUnsafeMutableBytes { buf in
                Darwin.recv(remoteFd, buf.baseAddress, capacity, 0)
            }
            if n <= 0 { break }
            guard hasPeer else { continue }
            var dst = peerAddr
            _ = recvBuffer.withUnsafeBytes { buf in
                withUnsafePointer(to: &dst) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        sendto(localFd, buf.baseAddress, n, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                    }
                }
            }
        }
    }

    private static func accessoryWifiInterface() -> (name: String, address: String)? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var current = list
        while let item = current {
            defer { current = item.pointee.ifa_next }
            let ifName = String(cString: item.pointee.ifa_name)
            guard ifName.hasPrefix("en"),
                  item.pointee.ifa_flags & UInt32(IFF_UP) != 0,
                  let address = item.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(cString: host)
            let parts = ip.split(separator: ".")
            if parts.count == 4, ip.hasPrefix("192.168.43."), let last = Int(parts[3]), (2...254).contains(last) {
                return (ifName, ip)
            }
        }
        return nil
    }

    private func stop() {
        guard !closed else { return }
        closed = true
        if let lSource = localSource {
            localSource = nil
            lSource.cancel()
        } else if localFd >= 0 {
            Darwin.close(localFd)
        }
        if let rSource = remoteSource {
            remoteSource = nil
            rSource.cancel()
        } else if remoteFd >= 0 {
            Darwin.close(remoteFd)
        }
        localFd = -1
        remoteFd = -1
    }

    public func close() {
        queue.async { [self] in stop() }
    }
}
#endif
