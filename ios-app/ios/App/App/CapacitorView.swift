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
///   info():   { sandbox, version, apple } — which APNs environment this build's device token
///             belongs to, and that this build can show Apple's sign-in sheet.
///   signIn({ url, callbackScheme }): opens the system sign-in sheet (Google refuses
///             embedded web views) and resolves with the benchpm:// URL it ends on.
///   appleSignIn({ nonce }): shows Sign in with Apple and resolves with
///             { identityToken, code, name }. The page makes the nonce and passes its hash;
///             Apple puts it in the token, and Bench's server checks the token and the nonce.
@objc(BenchAppPlugin)
public class BenchAppPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "BenchAppPlugin"
    public let jsName = "BenchApp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appleSignIn", returnType: CAPPluginReturnPromise)
    ]
    private var session: ASWebAuthenticationSession?
    // The Sign in with Apple request in progress, kept until Apple answers.
    private var appleCall: CAPPluginCall?
    private var appleController: ASAuthorizationController?

    @objc func info(_ call: CAPPluginCall) {
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        call.resolve(["sandbox": sandbox, "version": version, "apple": true])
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

    @objc func appleSignIn(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty else {
            call.reject("Sign in with Apple needs a nonce")
            return
        }
        DispatchQueue.main.async {
            if let waiting = self.appleCall {
                waiting.reject("Sign-in cancelled", "CANCELLED")
            }
            let request = ASAuthorizationAppleIDProvider().createRequest()
            // Apple only hands over the name the first time someone signs in to Bench.
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.appleCall = call
            self.appleController = controller
            controller.performRequests()
        }
    }
}

extension BenchAppPlugin: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        // An older sheet reporting late must not answer the newer request.
        guard controller === appleController else { return }
        let call = appleCall
        appleCall = nil
        appleController = nil
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let token = String(data: tokenData, encoding: .utf8) else {
            call?.reject("Apple didn’t finish the sign-in")
            return
        }
        var code = ""
        if let codeData = credential.authorizationCode {
            code = String(data: codeData, encoding: .utf8) ?? ""
        }
        var name = ""
        if let parts = credential.fullName {
            name = PersonNameComponentsFormatter.localizedString(from: parts, style: .default, options: [])
        }
        call?.resolve(["identityToken": token, "code": code, "name": name])
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        guard controller === appleController else { return }
        let call = appleCall
        appleCall = nil
        appleController = nil
        if let error = error as? ASAuthorizationError, error.code == .canceled {
            call?.reject("Sign-in cancelled", "CANCELLED")
        } else {
            // Most often: no Apple ID signed in on this phone. iOS's own text for it is unreadable.
            call?.reject("Sign in with Apple didn’t work. Check that you’re signed in to iCloud in Settings, then try again.")
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
