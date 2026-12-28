// set-default-browser: the small native helper of T-Agent Browser (item 1.6, "Default-browser registration" in docs/design/browser-app.md).
// macOS has one call that makes an app the default handler of a URL scheme (NSWorkspace.setDefaultApplication, macOS 12+); Electron does not wrap it.
//
//   set-default-browser [--set] [--app <path to the .app>]   make the app the default handler of http and https (macOS asks the person to confirm)
//   set-default-browser --status                            print the current default handler of http and https, changes nothing
//   set-default-browser --self-test                         check the logic against a fake workspace; touches no setting
//
// The app is, by default, the bundle that holds this helper (<App>.app/Contents/Resources/set-default-browser). Built by scripts/build-browser-app.js
// (swiftc, target macOS 12) and put into the app's Resources. Exit code 0 = done, 1 = a failure (the reason is on stderr).
import AppKit
import Foundation

let schemes = ["http", "https"]

// Shown to the person (the app translates it, so i18n/zh.js has the same text).
let notChangedMessage = "The default browser was not changed. To change it, try again and confirm the question from macOS."
// After a reported error the current handler is read this many times, with a pause before each further read.
let rereadAttempts = 6
let rereadPause: TimeInterval = 0.5

// The part of NSWorkspace this helper uses, so the self-test can replace it with a fake.
protocol Workspace {
    func defaultApplication(forScheme scheme: String) -> URL?
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void)
    func bundleIdentifier(of appURL: URL) -> String?
    // Runs `body` after a short pause.
    func pause(then body: @escaping () -> Void)
}

struct SystemWorkspace: Workspace {
    func defaultApplication(forScheme scheme: String) -> URL? {
        guard let probe = URL(string: "\(scheme)://example.com/") else { return nil }
        return NSWorkspace.shared.urlForApplication(toOpen: probe)
    }
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void) {
        NSWorkspace.shared.setDefaultApplication(at: appURL, toOpenURLsWithScheme: scheme, completion: completion)
    }
    func bundleIdentifier(of appURL: URL) -> String? {
        return Bundle(url: appURL)?.bundleIdentifier
    }
    func pause(then body: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + rereadPause, execute: body)
    }
}

// The .app that holds a file (the first path part that ends in ".app"), or nil.
func appBundleURL(containing path: String) -> URL? {
    var parts: [String] = []
    for part in path.split(separator: "/", omittingEmptySubsequences: true) {
        parts.append(String(part))
        if part.hasSuffix(".app") { return URL(fileURLWithPath: "/" + parts.joined(separator: "/"), isDirectory: true) }
    }
    return nil
}

func describe(_ url: URL?) -> String {
    guard let url = url else { return "none" }
    let id = Bundle(url: url)?.bundleIdentifier ?? "unknown bundle id"
    return "\(id) (\(url.path))"
}

// "http: <id> (<path>)" for every scheme, one per line.
func statusLines(_ workspace: Workspace) -> [String] {
    return schemes.map { "\($0): \(describe(workspace.defaultApplication(forScheme: $0)))" }
}

// Whether the current handler of the scheme is the app: the same bundle path, else the same bundle id.
func isHandler(_ workspace: Workspace, app: URL, scheme: String) -> Bool {
    guard let current = workspace.defaultApplication(forScheme: scheme) else { return false }
    if current.resolvingSymlinksInPath().path == app.resolvingSymlinksInPath().path { return true }
    guard let id = workspace.bundleIdentifier(of: app) else { return false }
    return workspace.bundleIdentifier(of: current) == id
}

// Reads the handler until it is the app or the attempts are used up (macOS can take a moment to update it).
func confirmHandler(_ workspace: Workspace, app: URL, scheme: String, attempts: Int = rereadAttempts, done: @escaping (Bool) -> Void) {
    if isHandler(workspace, app: app, scheme: scheme) { done(true); return }
    if attempts <= 1 { done(false); return }
    workspace.pause { confirmHandler(workspace, app: app, scheme: scheme, attempts: attempts - 1, done: done) }
}

// Sets the schemes one after the other, skipping those the app already handles (confirming http can cover https, and macOS then reports an
// error for a second call). A reported error counts only when the app really is not the handler; stops there. Calls `done` with nil or the message.
func setDefaults(_ workspace: Workspace, app: URL, remaining: [String] = schemes, done: @escaping (String?) -> Void) {
    guard let scheme = remaining.first else { done(nil); return }
    let next = { setDefaults(workspace, app: app, remaining: Array(remaining.dropFirst()), done: done) }
    if isHandler(workspace, app: app, scheme: scheme) { next(); return }
    workspace.setDefaultApplication(at: app, scheme: scheme) { error in
        if error == nil { next(); return }
        confirmHandler(workspace, app: app, scheme: scheme) { isApp in
            if isApp { next() } else { done(notChangedMessage) }
        }
    }
}

// MARK: self-test

final class FakeWorkspace: Workspace {
    var calls: [String] = []
    var failScheme: String? = nil
    var current: [String: URL] = [:]
    var identifiers: [String: String] = [:] // bundle path to bundle id
    var coversAll = false // setting one scheme sets them all, as confirming http does on macOS
    var errorAfterSet: String? = nil // this scheme is set, but the call reports an error
    var lateReads = 0 // with errorAfterSet: the handler shows only after this many pauses
    var pauses = 0
    private var late: (scheme: String, url: URL)? = nil
    func defaultApplication(forScheme scheme: String) -> URL? { return current[scheme] }
    func bundleIdentifier(of appURL: URL) -> String? { return identifiers[appURL.path] }
    func pause(then body: @escaping () -> Void) {
        pauses += 1
        if let waiting = late, pauses >= lateReads { current[waiting.scheme] = waiting.url; late = nil }
        body()
    }
    func setDefaultApplication(at appURL: URL, scheme: String, completion: @escaping (Error?) -> Void) {
        calls.append("\(scheme)=\(appURL.path)")
        if failScheme == scheme { completion(NSError(domain: "fake", code: 1, userInfo: [NSLocalizedDescriptionKey: "refused"])); return }
        if errorAfterSet == scheme {
            if lateReads > 0 { late = (scheme, appURL) } else { current[scheme] = appURL }
            completion(NSError(domain: "fake", code: 2, userInfo: [NSLocalizedDescriptionKey: "not opened"])); return
        }
        for name in coversAll ? schemes : [scheme] { current[name] = appURL }
        completion(nil)
    }
}

func selfTest() -> Int32 {
    var failures: [String] = []
    func check(_ ok: Bool, _ what: String) { if !ok { failures.append(what) } }

    check(appBundleURL(containing: "/Applications/T-Agent Browser.app/Contents/Resources/set-default-browser")?.path == "/Applications/T-Agent Browser.app", "finds the app that holds the helper")
    check(appBundleURL(containing: "/usr/local/bin/set-default-browser") == nil, "a helper outside an app has no bundle")
    check(describe(nil) == "none", "no handler reads as none")

    let app = URL(fileURLWithPath: "/Applications/T-Agent Browser.app", isDirectory: true)
    let fake = FakeWorkspace()
    var result: String?? = .none
    setDefaults(fake, app: app) { result = .some($0) }
    check(fake.calls == ["http=/Applications/T-Agent Browser.app", "https=/Applications/T-Agent Browser.app"], "sets http, then https, to the given app")
    check(result != nil && result! == nil, "a clean run reports no error")
    check(statusLines(fake).count == 2 && statusLines(fake)[0].hasPrefix("http: "), "status has one line per scheme")

    let failing = FakeWorkspace()
    failing.failScheme = "http"
    var failure: String?? = .none
    setDefaults(failing, app: app) { failure = .some($0) }
    check(failing.calls.count == 1, "stops at the first refused scheme")
    check(failure != nil && failure! == notChangedMessage, "a declined change says the default was not changed")
    check(failing.pauses == rereadAttempts - 1, "reads the handler again a few times before it reports")

    // One run over a prepared fake: the message (nil for success). The fake's pauses are immediate, so the run ends before this returns.
    func run(_ workspace: FakeWorkspace) -> String? {
        var message: String?? = .none
        setDefaults(workspace, app: app) { message = .some($0) }
        check(message != nil, "a run ends")
        return message ?? "no answer"
    }

    let covering = FakeWorkspace()
    covering.coversAll = true
    covering.failScheme = "https"
    check(run(covering) == nil && covering.calls.count == 1, "https is skipped when setting http covered it")

    let already = FakeWorkspace()
    already.current = ["http": app, "https": app]
    check(run(already) == nil && already.calls.isEmpty, "nothing is set when the app is the handler already")

    let reported = FakeWorkspace()
    reported.errorAfterSet = "https"
    check(run(reported) == nil && reported.pauses == 0, "an error counts as success when the app is the handler")

    let slow = FakeWorkspace()
    slow.errorAfterSet = "http"
    slow.lateReads = 3
    check(run(slow) == nil && slow.pauses == 3 && slow.calls.count == 2, "a handler that updates a moment later counts as success")

    let other = URL(fileURLWithPath: "/Applications/Other.app", isDirectory: true)
    let copy = URL(fileURLWithPath: "/Users/me/Applications/T-Agent Browser.app", isDirectory: true)
    let byId = FakeWorkspace()
    byId.identifiers = [app.path: "test.browser", copy.path: "test.browser", other.path: "test.other"]
    byId.current = ["http": copy, "https": copy]
    check(run(byId) == nil && byId.calls.isEmpty, "the same bundle id at another path is the app")
    byId.current = ["http": other, "https": other]
    byId.failScheme = "http"
    check(run(byId) == notChangedMessage, "another app is not the app")

    if failures.isEmpty { print("set-default-browser self-test: ok"); return 0 }
    for failure in failures { FileHandle.standardError.write(Data("self-test failed: \(failure)\n".utf8)) }
    print("set-default-browser self-test: FAILED")
    return 1
}

// MARK: main

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.contains("--self-test") { exit(selfTest()) }
if arguments.contains("--status") {
    for line in statusLines(SystemWorkspace()) { print(line) }
    exit(0)
}
for argument in arguments where argument.hasPrefix("--") && argument != "--set" && argument != "--app" {
    fail("Unknown option \(argument). Use --set, --status or --self-test.")
}
var appURL: URL?
if let index = arguments.firstIndex(of: "--app") {
    guard index + 1 < arguments.count else { fail("--app needs the path of the .app") }
    appURL = URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
} else {
    let me = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().path
    appURL = appBundleURL(containing: me)
}
guard let target = appURL, FileManager.default.fileExists(atPath: target.appendingPathComponent("Contents/Info.plist").path) else {
    fail("This helper is not inside an app bundle; pass --app <path to the .app>.")
}
setDefaults(SystemWorkspace(), app: target) { error in
    if let error = error { fail(error) }
    print("Default browser set to \(target.path)")
    exit(0)
}
// The system's confirmation sheet waits for the person; give up after two minutes.
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { fail("Timed out waiting for the confirmation.") }
RunLoop.main.run()
