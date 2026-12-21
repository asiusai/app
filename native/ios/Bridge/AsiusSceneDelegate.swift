import Capacitor
import UIKit

final class AsiusSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        if window == nil, let windowScene = scene as? UIWindowScene {
            let win = UIWindow(windowScene: windowScene)
            win.rootViewController = AsiusBridgeViewController()
            win.makeKeyAndVisible()
            window = win
        }
        self.scene(scene, openURLContexts: connectionOptions.urlContexts)
        for activity in connectionOptions.userActivities {
            self.scene(scene, continue: activity)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        AsiusRuntime.shared.setPhoneActive(true)
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        AsiusRuntime.shared.setPhoneActive(false)
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        AsiusRuntime.shared.setPhoneActive(false)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
            if let source = context.options.sourceApplication { options[.sourceApplication] = source }
            if let annotation = context.options.annotation { options[.annotation] = annotation }
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: context.url, options: options)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }
}
