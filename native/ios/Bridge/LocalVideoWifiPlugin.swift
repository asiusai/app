import AsiusCore
import Capacitor
import Darwin
import NetworkExtension
import UIKit

@objc(LocalVideoWifiPlugin)
public final class LocalVideoWifiPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LocalVideoWifiPlugin"
    public let jsName = "LocalVideoWifi"
    public let pluginMethods: [CAPPluginMethod] = ["connect", "disconnect", "routeAnswer"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    @MainActor private var session: LocalVideoWifiRequest?
    @MainActor private var pending: CAPPluginCall?
    @MainActor private var deadline: Task<Void, Never>?
    @MainActor private var joining: Task<Void, Never>?
    @MainActor private var routing = false
    @MainActor private var forwards: [LocalVideoDatagrams] = []
    @MainActor private var cancelled: [String] = []
    private var background: NSObjectProtocol?

    public override func load() {
        background = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.release("Local video closed while the app is in the background") }
        }
    }
    deinit { if let background { NotificationCenter.default.removeObserver(background) } }

    @objc func connect(_ call: CAPPluginCall) { Task { @MainActor in
        do {
            guard session == nil else { throw SessionError("Local video Wi-Fi is already starting") }
            let request = try LocalVideoWifiRequest(ssid: call.getString("ssid") ?? "", password: call.getString("password") ?? "", session: call.getString("session") ?? "")
            guard !cancelled.contains(request.session) else { throw SessionError("Local video closed") }
            guard UIApplication.shared.applicationState != .background else { throw SessionError("Open the app to connect local video") }
            session = request; pending = call
            deadline = Task { [weak self] in
                do { try await Task.sleep(nanoseconds: 60_000_000_000) } catch { return }
                guard self?.session?.session == request.session else { return }
                self?.release("Device Wi-Fi approval timed out. Tap the camera and approve the Join prompt.")
            }
            let configuration = NEHotspotConfiguration(ssid: request.ssid, passphrase: request.password, isWEP: false)
            configuration.joinOnce = true
            NEHotspotConfigurationManager.shared.apply(configuration) { [weak self] error in
                Task { @MainActor in
                    guard let self else { NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: request.ssid); return }
                    guard self.session?.session == request.session else {
                        // A late consent result must not resurrect a closed video session.
                        if self.session?.ssid != request.ssid { NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: request.ssid) }
                        return
                    }
                    if let error = error as NSError?, !(error.domain == NEHotspotConfigurationErrorDomain && error.code == NEHotspotConfigurationError.alreadyAssociated.rawValue) {
                        let denied = error.domain == NEHotspotConfigurationErrorDomain && error.code == NEHotspotConfigurationError.userDenied.rawValue
                        self.release(denied ? "Wi-Fi join was declined. Tap the camera and approve the Join prompt to view local video." : "Cannot join device Wi-Fi. Keep the phone near the device and try again.")
                        return
                    }
                    // Applying credentials does not mean DHCP has completed.
                    self.joining = Task { [weak self] in
                        for _ in 0..<100 {
                            guard let self, !Task.isCancelled, self.session?.session == request.session else { return }
                            if let address = Self.localAddress() {
                                self.deadline?.cancel(); self.deadline = nil
                                self.pending?.resolve(["address": address]); self.pending = nil
                                self.notifyListeners("state", data: ["session": request.session, "connected": true])
                                return
                            }
                            do { try await Task.sleep(nanoseconds: 200_000_000) } catch { return }
                        }
                        if self?.session?.session == request.session {
                            self?.release("Device Wi-Fi did not provide an address. Check Wi-Fi is enabled and try again.")
                        }
                    }
                }
            }
        } catch { call.reject(error.localizedDescription) }
    } }

    @objc func routeAnswer(_ call: CAPPluginCall) { Task { @MainActor in
        var created: [LocalVideoDatagrams] = []
        guard !routing else { call.reject("Local video routing is already starting"); return }
        routing = true
        defer { routing = false }
        do {
            guard let id = call.getString("session"), session?.session == id, pending == nil else { throw SessionError("Local video closed") }
            guard forwards.isEmpty else { throw SessionError("Local video routing is already open") }
            let answer = try LocalVideoAnswer(sdp: call.getString("sdp") ?? "")
            var ports: [UInt16: UInt16] = [:]
            for port in answer.ports {
                let forward = try LocalVideoDatagrams(port: port) { [weak self] reason in
                    Task { @MainActor in
                        guard self?.session?.session == id else { return }
                        self?.release(reason)
                    }
                }
                created.append(forward)
                // Register before awaiting, so disconnect also cancels startup.
                forwards.append(forward)
                ports[port] = try await forward.start()
                guard session?.session == id else { throw SessionError("Local video closed") }
            }
            call.resolve(["sdp": try answer.routed(to: ports)])
        } catch {
            created.forEach { $0.close() }
            call.reject(error.localizedDescription)
        }
    } }

    @objc func disconnect(_ call: CAPPluginCall) { Task { @MainActor in
        if let id = call.getString("session") {
            cancelled.append(id)
            if cancelled.count > 64 { cancelled.removeFirst(cancelled.count - 64) }
            if session?.session == id { release("Local video closed") }
        }
        call.resolve()
    } }

    @MainActor private func release(_ reason: String) {
        let previous = session; session = nil
        joining?.cancel(); joining = nil; deadline?.cancel(); deadline = nil
        forwards.forEach { $0.close() }; forwards.removeAll()
        pending?.reject(reason); pending = nil
        if let previous {
            NEHotspotConfigurationManager.shared.removeConfiguration(forSSID: previous.ssid)
            notifyListeners("state", data: ["session": previous.session, "connected": false, "error": reason])
        }
    }

    /// Read only the accessory subnet on a physical Wi-Fi interface, never a VPN tunnel.
    private static func localAddress() -> String? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0 else { return nil }
        defer { freeifaddrs(list) }
        var current = list
        while let item = current {
            defer { current = item.pointee.ifa_next }
            guard String(cString: item.pointee.ifa_name).hasPrefix("en"),
                  item.pointee.ifa_flags & UInt32(IFF_UP) != 0,
                  let address = item.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let value = String(cString: name)
            let parts = value.split(separator: ".")
            if parts.count == 4, value.hasPrefix("192.168.43."), let last = Int(parts[3]), (2...254).contains(last) { return value }
        }
        return nil
    }
}
