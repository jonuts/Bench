import SwiftUI
import Capacitor
import AuthenticationServices

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        BenchViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// Registers Bench's own plugin. (Kept in this file so the Xcode project needs no new entries.)
class BenchViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(BenchAppPlugin())
    }
}

/// What the Bench web app (public/js/native.js) asks of the phone.
///   info():   { sandbox } — which APNs environment this build's device token belongs to.
///   signIn({ url, callbackScheme }): opens the system sign-in sheet (Google refuses
///             embedded web views) and resolves with the benchpm:// URL it ends on.
@objc(BenchAppPlugin)
public class BenchAppPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "BenchAppPlugin"
    public let jsName = "BenchApp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?

    @objc func info(_ call: CAPPluginCall) {
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        call.resolve(["sandbox": sandbox, "version": version])
    }

    @objc func signIn(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw), url.scheme == "https",
              url.host == bridge?.config.serverURL.host else {
            call.reject("That sign-in address isn’t Bench’s")
            return
        }
        let scheme = call.getString("callbackScheme") ?? "benchpm"
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { [weak self] callbackURL, error in
                self?.session = nil
                if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.reject("Sign-in cancelled", "CANCELLED")
                } else if let error = error {
                    call.reject(error.localizedDescription)
                } else if let callbackURL = callbackURL {
                    call.resolve(["url": callbackURL.absoluteString])
                } else {
                    call.reject("Sign-in didn’t finish")
                }
            }
            session.presentationContextProvider = self
            // Shares Safari's Google sign-in, so people rarely retype their password.
            session.prefersEphemeralWebBrowserSession = false
            self.session = session
            session.start()
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
