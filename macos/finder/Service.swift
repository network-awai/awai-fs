// Client of awai.graph.service: the saved drive, as that process serves it on 127.0.0.1.
import FileProvider
import Foundation
import UniformTypeIdentifiers

struct Entry: Decodable {
    let path: String
    var dir: Bool?
    var size: Int64?
    var mtime: Double?
    var mode: Int?
    var version: String?
    enum CodingKeys: String, CodingKey { case path, dir = "dir?", size, mtime, mode, version }
    var isDirectory: Bool { dir == true }
}
struct Reply: Decodable {
    let sequence: Int
    var item: Entry?
    var items: [Entry]?
    var next: String?
    var updated: [Entry]?
    var removed: [Entry]?
    var expired: Bool?
}

final class Service {
    private let url: URL, token: String
    private let session: URLSession

    init?(port: Int, token: String) {
        guard (1...65535).contains(port), !token.isEmpty, let url = URL(string: "http://127.0.0.1:\(port)/") else { return nil }
        self.url = url
        self.token = token
        let configuration = URLSessionConfiguration.ephemeral // nothing is cached on disk
        configuration.connectionProxyDictionary = [:]
        configuration.timeoutIntervalForRequest = 30
        session = URLSession(configuration: configuration)
    }

    private func request(_ body: [String: Any]) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        return request
    }
    private static func failure(_ error: Error?, _ response: URLResponse?) -> Error? {
        if error != nil { return NSFileProviderError(.serverUnreachable) }
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return nil
        case 401: return NSFileProviderError(.notAuthenticated)
        case 404: return NSFileProviderError(.noSuchItem)
        case 409: return NSFileProviderError(.versionNoLongerAvailable)
        default: return NSFileProviderError(.cannotSynchronize)
        }
    }

    @discardableResult
    func ask(_ body: [String: Any], _ done: @escaping (Result<Reply, Error>) -> Void) -> URLSessionTask {
        let task = session.dataTask(with: request(body)) { data, response, error in
            if let failure = Self.failure(error, response) { return done(.failure(failure)) }
            guard let data, let reply = try? JSONDecoder().decode(Reply.self, from: data) else {
                return done(.failure(NSFileProviderError(.cannotSynchronize)))
            }
            done(.success(reply))
        }
        task.resume()
        return task
    }

    /// One version of a file, as a new file in `directory`. Anything short of the whole file is an error.
    func read(_ entry: Entry, into directory: URL, _ done: @escaping (Result<URL, Error>) -> Void) -> Progress {
        let task = session.downloadTask(with: request(["op": "read", "path": entry.path, "version": entry.version ?? ""])) { file, response, error in
            if let failure = Self.failure(error, response) { return done(.failure(failure)) }
            do {
                guard let file, let size = try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int64, size == entry.size
                else { throw NSFileProviderError(.cannotSynchronize) }
                let target = directory.appendingPathComponent(UUID().uuidString)
                try FileManager.default.moveItem(at: file, to: target)
                done(.success(target))
            } catch { done(.failure(error)) }
        }
        task.resume()
        return task.progress
    }
}

/// A file or directory of the drive. Read-only: no capability lets Finder change, move or remove it.
final class Item: NSObject, NSFileProviderItem {
    let entry: Entry
    init(_ entry: Entry) { self.entry = entry }
    static let root = Item(Entry(path: "", dir: true))

    // A path's identifier says which kind it is, so that replacing a file by a directory makes a new item.
    static func identifier(_ path: String, directory: Bool) -> NSFileProviderItemIdentifier {
        path.isEmpty ? .rootContainer : NSFileProviderItemIdentifier((directory ? "d:" : "f:") + path)
    }
    static func location(_ identifier: NSFileProviderItemIdentifier) -> (path: String, directory: Bool)? {
        if identifier == .rootContainer { return ("", true) }
        let raw = identifier.rawValue
        if raw.hasPrefix("d:") { return (String(raw.dropFirst(2)), true) }
        if raw.hasPrefix("f:") { return (String(raw.dropFirst(2)), false) }
        return nil
    }

    var itemIdentifier: NSFileProviderItemIdentifier { Self.identifier(entry.path, directory: entry.isDirectory) }
    var parentItemIdentifier: NSFileProviderItemIdentifier {
        guard let slash = entry.path.lastIndex(of: "/") else { return .rootContainer }
        return Self.identifier(String(entry.path[..<slash]), directory: true)
    }
    var filename: String { entry.path.isEmpty ? "AwaiFS" : String(entry.path.split(separator: "/").last!) }
    var contentType: UTType { entry.isDirectory ? .folder : UTType(filenameExtension: (filename as NSString).pathExtension) ?? .data }
    var capabilities: NSFileProviderItemCapabilities {
        entry.isDirectory ? [.allowsReading, .allowsContentEnumerating] : [.allowsReading]
    }
    var fileSystemFlags: NSFileProviderFileSystemFlags {
        entry.isDirectory || (entry.mode ?? 0) & 0o100 != 0 ? [.userReadable, .userExecutable] : [.userReadable]
    }
    var documentSize: NSNumber? { entry.size.map { NSNumber(value: $0) } }
    var contentModificationDate: Date? { entry.mtime.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil } }
    var itemVersion: NSFileProviderItemVersion {
        let version = Data((entry.version ?? "directory").utf8)
        return NSFileProviderItemVersion(contentVersion: version, metadataVersion: version)
    }
}

/// A directory's contents, or with no path what has changed anywhere (the working set).
final class Enumerator: NSObject, NSFileProviderEnumerator {
    private let service: Service, path: String?
    init(_ service: Service, path: String?) { self.service = service; self.path = path }
    func invalidate() {}

    private struct Page: Codable { let sequence: Int; let from: String }

    func enumerateItems(for observer: NSFileProviderEnumerationObserver, startingAt page: NSFileProviderPage) {
        guard let path else { return observer.finishEnumerating(upTo: nil) }
        let resumed = try? JSONDecoder().decode(Page.self, from: page.rawValue) // the first page is not one of ours
        service.ask(["op": "list", "path": path, "from": resumed?.from ?? ""]) { result in
            switch result {
            case .failure(let error): observer.finishEnumeratingWithError(error)
            case .success(let reply):
                // Pages of two different commits do not make one list.
                if let resumed, resumed.sequence != reply.sequence { return observer.finishEnumeratingWithError(NSFileProviderError(.pageExpired)) }
                observer.didEnumerate((reply.items ?? []).map(Item.init))
                let next = reply.next.flatMap { try? JSONEncoder().encode(Page(sequence: reply.sequence, from: $0)) }
                observer.finishEnumerating(upTo: next.map { NSFileProviderPage($0) })
            }
        }
    }

    static func anchor(_ sequence: Int) -> NSFileProviderSyncAnchor { NSFileProviderSyncAnchor(Data(String(sequence).utf8)) }

    func currentSyncAnchor(completionHandler: @escaping (NSFileProviderSyncAnchor?) -> Void) {
        service.ask(["op": "head"]) { completionHandler((try? $0.get()).map { Self.anchor($0.sequence) }) }
    }

    func enumerateChanges(for observer: NSFileProviderChangeObserver, from anchor: NSFileProviderSyncAnchor) {
        guard let since = Int(String(decoding: anchor.rawValue, as: UTF8.self)) else {
            return observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
        }
        service.ask(["op": "changes", "since": since]) { result in
            switch result {
            case .failure(let error): observer.finishEnumeratingWithError(error)
            case .success(let reply):
                guard reply.expired != true, let updated = reply.updated, let removed = reply.removed else {
                    return observer.finishEnumeratingWithError(NSFileProviderError(.syncAnchorExpired))
                }
                // All the changes of a drive can be many, and the observer says how many it takes at a time.
                let size = max(1, min(observer.suggestedBatchSize ?? 200, 200))
                for start in stride(from: 0, to: updated.count, by: size) {
                    observer.didUpdate(updated[start..<min(start + size, updated.count)].map(Item.init))
                }
                for start in stride(from: 0, to: removed.count, by: size) {
                    observer.didDeleteItems(withIdentifiers: removed[start..<min(start + size, removed.count)].map { Item.identifier($0.path, directory: $0.isDirectory) })
                }
                observer.finishEnumeratingChanges(upTo: Self.anchor(reply.sequence), moreComing: false)
            }
        }
    }
}

/// Looks an item up, and reads a file, for the extension.
extension Service {
    func item(_ identifier: NSFileProviderItemIdentifier, _ done: @escaping (Result<Item, Error>) -> Void) {
        guard let (path, directory) = Item.location(identifier) else { return done(.failure(NSFileProviderError(.noSuchItem))) }
        if path.isEmpty { return done(.success(.root)) }
        ask(["op": "item", "path": path]) { result in
            done(result.flatMap { reply in
                guard let entry = reply.item, entry.isDirectory == directory else { return .failure(NSFileProviderError(.noSuchItem)) }
                return .success(Item(entry))
            })
        }
    }
    func contents(_ identifier: NSFileProviderItemIdentifier, into directory: URL, _ done: @escaping (Result<(URL, Item), Error>) -> Void) -> Progress {
        let progress = Progress(totalUnitCount: 100)
        item(identifier) { [self] result in
            switch result {
            case .failure(let error): done(.failure(error))
            case .success(let item) where item.entry.isDirectory: done(.failure(NSFileProviderError(.noSuchItem)))
            case .success(let item):
                progress.addChild(read(item.entry, into: directory) { done($0.map { ($0, item) }) }, withPendingUnitCount: 100)
            }
        }
        return progress
    }
}
