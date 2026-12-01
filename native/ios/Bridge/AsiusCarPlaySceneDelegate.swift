import CarPlay
import UIKit

final class AsiusCarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController, to window: CPWindow) {
        CarPlayController.shared.connect(scene: scene.session.persistentIdentifier, controller: controller, window: window)
    }
    func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnect controller: CPInterfaceController, from window: CPWindow) {
        CarPlayController.shared.disconnect(scene: scene.session.persistentIdentifier, controller: controller)
        window.rootViewController = nil
    }
}

final class AsiusCarPlayDashboardDelegate: UIResponder, CPTemplateApplicationDashboardSceneDelegate {
    func templateApplicationDashboardScene(_ scene: CPTemplateApplicationDashboardScene, didConnect controller: CPDashboardController, to window: UIWindow) {
        CarPlayController.shared.connectDashboard(scene: scene.session.persistentIdentifier, window: window)
    }
    func templateApplicationDashboardScene(_ scene: CPTemplateApplicationDashboardScene, didDisconnect controller: CPDashboardController, from window: UIWindow) {
        CarPlayController.shared.disconnect(scene: scene.session.persistentIdentifier, controller: nil)
        window.rootViewController = nil
    }
}
