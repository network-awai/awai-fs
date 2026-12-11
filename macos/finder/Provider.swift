// The File Provider extension: a saved drive in Finder, read-only.
import FileProvider
import Foundation

final class Provider: NSObject, NSFileProviderReplicatedExtension {
    private let domain: NSFileProviderDomain, service: Service?

    required init(domain: NSFileProviderDomain) {
        self.domain = domain
        service = (domain.userInfo?["port"] as? Int).flatMap { port in
            (domain.userInfo?["token"] as? String).flatMap { Service(port: port, token: $0) }
        }
        super.init()
    }
    func invalidate() {}

    func item(for identifier: NSFileProviderItemIdentifier, request: NSFileProviderRequest,
              completionHandler: @escaping (NSFileProviderItem?, Error?) -> Void) -> Progress {
        if let service {
            service.item(identifier) { result in
                switch result {
                case .success(let item): completionHandler(item, nil)
                case .failure(let error): completionHandler(nil, error)
                }
            }
        } else { completionHandler(nil, NSFileProviderError(.notAuthenticated)) }
        return Progress()
    }

    func fetchContents(for identifier: NSFileProviderItemIdentifier, version: NSFileProviderItemVersion?, request: NSFileProviderRequest,
                       completionHandler: @escaping (URL?, NSFileProviderItem?, Error?) -> Void) -> Progress {
        guard let service, let manager = NSFileProviderManager(for: domain) else {
            completionHandler(nil, nil, NSFileProviderError(.notAuthenticated)); return Progress()
        }
        do {
            return service.contents(identifier, into: try manager.temporaryDirectoryURL()) { result in
                switch result {
                case .success(let (file, item)): completionHandler(file, item, nil)
                case .failure(let error): completionHandler(nil, nil, error)
                }
            }
        } catch { completionHandler(nil, nil, error); return Progress() }
    }

    func enumerator(for container: NSFileProviderItemIdentifier, request: NSFileProviderRequest) throws -> NSFileProviderEnumerator {
        guard let service else { throw NSFileProviderError(.notAuthenticated) }
        if container == .workingSet { return Enumerator(service, path: nil) }
        guard let (path, directory) = Item.location(container), directory else { throw NSFileProviderError(.noSuchItem) }
        return Enumerator(service, path: path)
    }

    // Read-only. Finder offers none of these, but a program could still try.
    private let refused = CocoaError(.fileWriteNoPermission)
    func createItem(basedOn template: NSFileProviderItem, fields: NSFileProviderItemFields, contents: URL?, options: NSFileProviderCreateItemOptions,
                    request: NSFileProviderRequest, completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        completionHandler(nil, [], false, refused); return Progress()
    }
    func modifyItem(_ item: NSFileProviderItem, baseVersion: NSFileProviderItemVersion, changedFields: NSFileProviderItemFields, contents: URL?,
                    options: NSFileProviderModifyItemOptions, request: NSFileProviderRequest,
                    completionHandler: @escaping (NSFileProviderItem?, NSFileProviderItemFields, Bool, Error?) -> Void) -> Progress {
        completionHandler(nil, [], false, refused); return Progress()
    }
    func deleteItem(identifier: NSFileProviderItemIdentifier, baseVersion: NSFileProviderItemVersion, options: NSFileProviderDeleteItemOptions,
                    request: NSFileProviderRequest, completionHandler: @escaping (Error?) -> Void) -> Progress {
        completionHandler(refused); return Progress()
    }
}
