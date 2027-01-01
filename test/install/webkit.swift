// The agent's page in the browser engine of this Mac, Safari's, with the password given as a person gives it: in answer to the
// browser's own question. usage: webkit <page's address> <user> <password> <words the page shows> <command to restart the agent>
import Cocoa
import WebKit

let args = CommandLine.arguments
func say(_ text: String) { print(text); fflush(stdout) }

@MainActor final class Page: NSObject, WKNavigationDelegate {
  let view: WKWebView
  var asked = 0
  override init() {
    view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 800))
    super.init()
    view.navigationDelegate = self
  }
  func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
               completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    asked += 1
    say("the browser asks for the password: \(challenge.protectionSpace.authenticationMethod), after \(challenge.previousFailureCount) failures, for \(challenge.failureResponse?.url?.path ?? "?")")
    completionHandler(.useCredential, URLCredential(user: args[2], password: args[3], persistence: .forSession))
  }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { say("the page did not load: \(error)"); exit(1) }

  func text() async -> String { (try? await view.evaluateJavaScript("document.body.innerText")) as? String ?? "" }
  func until(_ what: String, _ seconds: Int = 45, _ ok: (String) -> Bool) async {
    for _ in 0..<(seconds * 2) { if ok(await text()) { return }; try? await Task.sleep(nanoseconds: 500_000_000) }
    say("no \(what). The page:\n\(String((await text()).prefix(2500)))\nasked for the password \(asked) times"); exit(1)
  }
  func answers(_ text: String) -> Int { text.components(separatedBy: "MOCK-REPLY-OK").count }
  func write(_ message: String) async {
    let before = answers(await text())
    _ = try? await view.evaluateJavaScript("""
      { const box = document.querySelector('textarea[placeholder^="Type a message"]');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, '\(message)');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Send').click(); }; 0
      """)
    await until("answer to \(message)") { answers($0) > before }
    say("answered: \(message)")
  }
  func run() async {
    view.load(URLRequest(url: URL(string: args[1])!))
    await until("conversation") { $0.contains(args[4]) }
    say("the conversation is on the page")
    await write("from the page 1")
    let anew = Process(); anew.executableURL = URL(fileURLWithPath: args[5]); try! anew.run()
    while anew.isRunning { try? await Task.sleep(nanoseconds: 200_000_000) }
    say("the agent started anew: \(anew.terminationStatus)"); if anew.terminationStatus != 0 { exit(1) }
    try? await Task.sleep(nanoseconds: 12_000_000_000)
    await write("from the page after the restart")
    say("asked for the password \(asked) times"); exit(asked == 1 ? 0 : 1)
  }
}

@main struct Main {
  @MainActor static func main() {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let page = Page()
    let window = NSWindow(contentRect: page.view.frame, styleMask: [.titled], backing: .buffered, defer: false)
    window.contentView = page.view
    window.makeKeyAndOrderFront(nil)
    app.activate(ignoringOtherApps: true)
    Task { @MainActor in await page.run() }
    withExtendedLifetime((page, window)) { app.run() }
  }
}
