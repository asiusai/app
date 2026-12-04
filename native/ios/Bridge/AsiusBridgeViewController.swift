import AsiusCore
import Capacitor
import UIKit

@MainActor final class AsiusRuntime {
    static let shared = AsiusRuntime()
    let bluetooth: BleLink
    let session: DeviceSession
    private var activity = SessionActivity()

    func setPhoneActive(_ active: Bool) { setActive("phone", active: active) }
    func setCarPlayActive(_ scene: String, active: Bool) { setActive("carplay:\(scene)", active: active) }
    private func setActive(_ owner: String, active: Bool) {
        activity.set(owner, active: active)
        session.setActive(activity.isActive)
    }
    private init() {
        let bluetooth = BleLink()
        self.bluetooth = bluetooth
        let session = DeviceSession(store: KeychainSessionStore(), bluetooth: bluetooth)
        self.session = session
        setPhoneActive(UIApplication.shared.applicationState != .background)
    }
}

@objc(AsiusBridgeViewController)
final class AsiusBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(DeviceSessionPlugin())
        bridge?.registerPluginInstance(LocalVideoWifiPlugin())
    }
}
