// The app that carries the extension. Registers nothing unless told to, and touches only its own test domain.
//   AwaiFSFinder register <state file> | refresh | remove | list
import FileProvider
import Foundation

let identifier = NSFileProviderDomainIdentifier("awai-fs-test")
func finish(_ error: Error?, _ message: String) -> Never {
    print(error.map { "failed: \($0)" } ?? message)
    exit(error == nil ? 0 : 1)
}
func domain(_ use: @escaping (NSFileProviderDomain) -> Void) {
    NSFileProviderManager.getDomainsWithCompletionHandler { domains, error in
        guard let found = domains.first(where: { $0.identifier == identifier }) else { finish(error, "not registered") }
        use(found)
    }
}

let arguments = CommandLine.arguments
switch arguments.dropFirst().first {
case "register" where arguments.count == 3:
    struct State: Decodable { let port: Int; let token: String }
    guard let data = FileManager.default.contents(atPath: arguments[2]), let state = try? JSONDecoder().decode(State.self, from: data)
    else { finish(CocoaError(.fileReadCorruptFile), "") }
    let domain = NSFileProviderDomain(identifier: identifier, displayName: "AwaiFS test")
    domain.supportsSyncingTrash = false
    domain.userInfo = ["port": state.port, "token": state.token]
    NSFileProviderManager.add(domain) { finish($0, "registered \(identifier.rawValue)") }
case "refresh": // a commit was saved
    domain { NSFileProviderManager(for: $0)!.signalEnumerator(for: .workingSet) { finish($0, "refreshed") } }
case "remove":
    domain { NSFileProviderManager.remove($0, mode: .removeAll) { _, error in finish(error, "removed") } }
case "list":
    NSFileProviderManager.getDomainsWithCompletionHandler { domains, error in
        finish(error, domains.map { "\($0.identifier.rawValue) \"\($0.displayName)\"" }.joined(separator: "\n"))
    }
default:
    print("usage: AwaiFSFinder register <state file> | refresh | remove | list")
    exit(arguments.count > 1 ? 2 : 0)
}
dispatchMain()
