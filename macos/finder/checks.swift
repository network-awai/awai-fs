// Drives the extension's own enumerator and reader against a running service, without registering anything.
//   checks <state file> <directory with the same files>
import FileProvider
import Foundation

final class Listing: NSObject, NSFileProviderEnumerationObserver {
    var items: [Item] = [], page: NSFileProviderPage?, error: Error?
    let done = DispatchSemaphore(value: 0)
    func didEnumerate(_ updated: [NSFileProviderItemProtocol]) { items += updated.map { $0 as! Item } }
    func finishEnumerating(upTo next: NSFileProviderPage?) { page = next; done.signal() }
    func finishEnumeratingWithError(_ e: Error) { error = e; done.signal() }
}
final class Changes: NSObject, NSFileProviderChangeObserver {
    var updated: [Item] = [], removed: [NSFileProviderItemIdentifier] = [], anchor: NSFileProviderSyncAnchor?, error: Error?
    let done = DispatchSemaphore(value: 0)
    func didUpdate(_ items: [NSFileProviderItemProtocol]) { updated += items.map { $0 as! Item } }
    func didDeleteItems(withIdentifiers ids: [NSFileProviderItemIdentifier]) { removed += ids }
    func finishEnumeratingChanges(upTo a: NSFileProviderSyncAnchor, moreComing: Bool) { anchor = a; done.signal() }
    func finishEnumeratingWithError(_ e: Error) { error = e; done.signal() }
}
func check(_ ok: Bool, _ what: String) { if !ok { print("FAILED: \(what)"); exit(1) } }
func wait<T>(_ start: (@escaping (T) -> Void) -> Void) -> T {
    let done = DispatchSemaphore(value: 0); var value: T?
    start { value = $0; done.signal() }
    done.wait(); return value!
}

struct State: Decodable { let port: Int; let token: String }
let state = try JSONDecoder().decode(State.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let source = URL(fileURLWithPath: CommandLine.arguments[2])
let service = Service(port: state.port, token: state.token)!
let temporary = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: temporary) }

func list(_ path: String) -> [Item] {
    var all: [Item] = [], page = NSFileProviderPage(NSFileProviderPage.initialPageSortedByName as Data)
    while true {
        let listing = Listing()
        Enumerator(service, path: path).enumerateItems(for: listing, startingAt: page)
        listing.done.wait()
        check(listing.error == nil, "list \(path): \(String(describing: listing.error))")
        all += listing.items
        guard let next = listing.page else { return all }
        page = next
    }
}
func walk(_ path: String) -> [Item] { list(path).flatMap { $0.entry.isDirectory ? [$0] + walk($0.entry.path) : [$0] } }

let all = walk("")
check(Set(all.map(\.itemIdentifier)).count == all.count, "an item is listed twice")
let expected = Set(FileManager.default.enumerator(atPath: source.path)!.map { $0 as! String })
check(Set(all.map(\.entry.path)) == expected, "the listing differs from the directory")
for item in all {
    check(!item.capabilities.contains(.allowsWriting) && !item.capabilities.contains(.allowsDeleting) && !item.capabilities.contains(.allowsRenaming), "read-only")
    let parent: Result<Item, Error> = wait { service.item(item.parentItemIdentifier, $0) }
    check((try? parent.get().entry.isDirectory) == true, "the parent of \(item.entry.path)")
    let again: Result<Item, Error> = wait { service.item(item.itemIdentifier, $0) }
    check((try? again.get().itemVersion) == item.itemVersion, "looking \(item.entry.path) up")
    if !item.entry.isDirectory {
        let read: Result<(URL, Item), Error> = wait { done in _ = service.contents(item.itemIdentifier, into: temporary) { done($0) } }
        check((try? Data(contentsOf: read.get().0)) == (try? Data(contentsOf: source.appendingPathComponent(item.entry.path))), "the contents of \(item.entry.path)")
    }
}
for wrong in ["f:nothing", "d:nothing", "x", "f:../etc/passwd"] {
    let found: Result<Item, Error> = wait { service.item(NSFileProviderItemIdentifier(wrong), $0) }
    check((try? found.get()) == nil, "\(wrong) exists")
}
var stale = all.first { !$0.entry.isDirectory }!.entry
stale.version = "old"
let old: Result<URL, Error> = wait { done in _ = service.read(stale, into: temporary) { done($0) } }
if case .failure(let error) = old { check((error as? NSFileProviderError)?.code == .versionNoLongerAvailable, "an old version: \(error)") } else { check(false, "an old version was read") }

let changes = Changes()
Enumerator(service, path: nil).enumerateChanges(for: changes, from: Enumerator.anchor(0))
changes.done.wait()
check(Set(changes.updated.map(\.entry.path)) == expected && changes.removed.isEmpty, "everything is new since the start")
let current: NSFileProviderSyncAnchor? = wait { Enumerator(service, path: nil).currentSyncAnchor(completionHandler: $0) }
check(current == changes.anchor, "the anchor")
let future = Changes()
Enumerator(service, path: nil).enumerateChanges(for: future, from: Enumerator.anchor(1000))
future.done.wait()
check((future.error as? NSFileProviderError)?.code == .syncAnchorExpired, "a future anchor")

let intruder: Result<Reply, Error> = wait { Service(port: state.port, token: "wrong")!.ask(["op": "head"], $0) }
check((try? intruder.get()) == nil, "a wrong token is accepted")
let nobody: Result<Reply, Error> = wait { Service(port: 1, token: "x")!.ask(["op": "head"], $0) }
if case .failure(let error) = nobody { check((error as? NSFileProviderError)?.code == .serverUnreachable, "no service: \(error)") }
print("ok: \(all.count) items")
