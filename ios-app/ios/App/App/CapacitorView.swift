import SwiftUI
import Capacitor
import AuthenticationServices
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        BenchViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

// Registers Bench's own plugin. (Kept in this file so the Xcode project needs no new entries.)
// Also catches a swipe in from the left edge natively: WebKit doesn't reliably pass touches
// that start at the screen edge to the page, so the page never saw them. The page decides
// what the swipe does (go back, or open the side menu) in public/js/gesture.js.
class BenchViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(BenchAppPlugin())
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(edgeSwipe(_:)))
        edge.edges = .left
        edge.delegate = self
        view.addGestureRecognizer(edge)
    }

    @objc private func edgeSwipe(_ g: UIScreenEdgePanGestureRecognizer) {
        guard g.state == .ended else { return }
        let dx = g.translation(in: g.view).x
        let vx = g.velocity(in: g.view).x
        guard dx > 50 || (dx > 20 && vx > 300) else { return }
        webView?.evaluateJavaScript("window.benchEdgeSwipe && window.benchEdgeSwipe()", completionHandler: nil)
    }

    // Let the page keep scrolling and tapping alongside the edge swipe.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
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
