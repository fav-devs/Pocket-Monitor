import Darwin
import ExpoModulesCore
import Foundation
import UIKit

/// `PocketHandoffIosStatus` in src/handoff.ts.
@Record
struct PocketHandoffStatusRecord {
  var appGroup: String = ""
  var available: Bool = false
  var aiCutInstalled: Bool = false
}

/// `PocketHandoffBatchRecord` in src/handoff.ts.
@Record
struct PocketHandoffBatchRecord {
  var id: String = ""
  var sources: [String] = []
  var names: [String] = []
}

final class PocketHandoffException: Exception, @unchecked Sendable {
  private let text: String
  init(_ text: String) {
    self.text = text
    super.init()
  }
  override var reason: String { text }
}

/// JS module `PocketHandoff` (src/handoff.ts), iOS side: AI Cut's inbox in the shared App Group
/// container (`docs/clip-metadata.md` §6). TypeScript decides what a batch holds and what its
/// files are called; this only writes the folder and opens AI Cut.
@ExpoModule("PocketHandoff")
public final class PocketHandoffModule: Module {
  @JS @MainActor
  func status() async -> PocketHandoffStatusRecord {
    PocketHandoffStatusRecord(
      appGroup: PocketHandoffInbox.appGroupId,
      available: PocketHandoffInbox.container() != nil,
      aiCutInstalled: PocketHandoffInbox.aiCutInstalled())
  }

  @JS
  func writeBatch(batch: PocketHandoffBatchRecord) async throws -> String {
    let id = batch.id
    let sources = batch.sources
    let names = batch.names
    do {
      let url = try await Task.detached(priority: .userInitiated) {
        try PocketHandoffInbox.write(id: id, sources: sources, names: names)
      }.value
      return url.path
    } catch let error as PocketHandoffError {
      throw PocketHandoffException(error.description)
    } catch {
      throw PocketHandoffException("Could not write the batch: \(error.localizedDescription)")
    }
  }

  @JS @MainActor
  func openAiCut(batchId: String) async -> Bool {
    guard PocketHandoffInbox.isSafeId(batchId),
      let url = PocketHandoffInbox.importURL(batchId),
      PocketHandoffInbox.aiCutInstalled()
    else { return false }
    return await UIApplication.shared.open(url)
  }
}

enum PocketHandoffError: Error, CustomStringConvertible {
  case unavailable(String)
  case badBatch
  case badName(String)
  case missing(String)
  case noSpace(needed: Int64, free: Int64)

  var description: String {
    switch self {
    case .unavailable(let group): return "AI Cut's inbox is not available in this build (App Group \(group))."
    case .badBatch: return "Not a batch."
    case .badName(let name): return "Not a file name for a batch: \(name)."
    case .missing(let name): return "\(name) is no longer on this phone."
    case .noSpace(let needed, let free):
      let format = ByteCountFormatter()
      return "Not enough space: \(format.string(fromByteCount: needed)) needed, \(format.string(fromByteCount: free)) free."
    }
  }
}

/// The App Group inbox. Layout (contract v1): `<container>/Inbox/<batch id>/` with the clips,
/// sidecars and `handoff.json`, written as `Inbox/.partial-<batch id>/` and renamed, so AI Cut never
/// reads half a batch (it skips folders starting with `.`).
enum PocketHandoffInbox {
  static let defaultAppGroup = "group.video.sondr.shared"
  static let inboxName = "Inbox"
  static let partialPrefix = ".partial-"
  /// Kept free when a file must be copied rather than cloned.
  static let spareBytes: Int64 = 200 * 1024 * 1024

  /// `PocketHandoffAppGroup` in Info.plist (the config plugin sets it), else the default.
  static var appGroupId: String {
    let configured = (Bundle.main.object(forInfoDictionaryKey: "PocketHandoffAppGroup") as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return configured.isEmpty ? defaultAppGroup : configured
  }

  /// Nil when this build is not signed with the App Group: the route is unavailable.
  static func container() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)
  }

  static func importURL(_ id: String) -> URL? {
    var components = URLComponents()
    components.scheme = "sondr"
    components.host = "import"
    components.queryItems = [URLQueryItem(name: "source", value: "pocketmonitor"), URLQueryItem(name: "batch", value: id)]
    return components.url
  }

  /// Needs `sondr` in `LSApplicationQueriesSchemes` (the config plugin adds it).
  @MainActor
  static func aiCutInstalled() -> Bool {
    guard let url = URL(string: "sondr://") else { return false }
    return UIApplication.shared.canOpenURL(url)
  }

  static func isSafeId(_ id: String) -> Bool {
    (8...64).contains(id.count) && id.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "-") }
  }

  static func isSafeName(_ name: String) -> Bool {
    !name.isEmpty && !name.hasPrefix(".") && !name.contains("/") && !name.contains("\0") && name.utf8.count <= 255
  }

  static func fileURL(_ source: String) -> URL? {
    if source.hasPrefix("file:") { return URL(string: source) }
    if source.hasPrefix("/") { return URL(fileURLWithPath: source) }
    return nil
  }

  /// Writes the batch and returns its folder. A batch id already in the inbox is done (a retry
  /// after a restart that interrupted the send after its rename).
  static func write(id: String, sources: [String], names: [String]) throws -> URL {
    guard isSafeId(id), !sources.isEmpty, sources.count == names.count else { throw PocketHandoffError.badBatch }
    guard let container = container() else { throw PocketHandoffError.unavailable(appGroupId) }
    let fm = FileManager.default
    let inbox = container.appendingPathComponent(inboxName, isDirectory: true)
    let done = inbox.appendingPathComponent(id, isDirectory: true)
    if fm.fileExists(atPath: done.path) { return done }

    // Every file is checked before anything is written.
    var seen = Set<String>()
    var pairs: [(URL, String)] = []
    for (source, name) in zip(sources, names) {
      guard isSafeName(name), seen.insert(name.lowercased()).inserted else { throw PocketHandoffError.badName(name) }
      guard let url = fileURL(source), fm.fileExists(atPath: url.path) else { throw PocketHandoffError.missing(name) }
      pairs.append((url, name))
    }

    try fm.createDirectory(at: inbox, withIntermediateDirectories: true)
    let partial = inbox.appendingPathComponent(partialPrefix + id, isDirectory: true)
    if fm.fileExists(atPath: partial.path) { try? fm.removeItem(at: partial) }
    try fm.createDirectory(at: partial, withIntermediateDirectories: false)
    do {
      for (source, name) in pairs {
        try place(source, at: partial.appendingPathComponent(name, isDirectory: false), volume: container)
      }
      // rename(2) inside one volume: the batch appears whole.
      try fm.moveItem(at: partial, to: done)
      return done
    } catch {
      try? fm.removeItem(at: partial)
      throw error
    }
  }

  /// An APFS clone first: instant and no extra space while neither copy changes. Otherwise (another
  /// volume, or a file system without clones) a copy, after checking it fits.
  static func place(_ source: URL, at destination: URL, volume: URL) throws {
    let cloned = source.withUnsafeFileSystemRepresentation { src in
      destination.withUnsafeFileSystemRepresentation { dst in
        guard let src, let dst else { return false }
        return clonefile(src, dst, 0) == 0
      }
    }
    if cloned { return }
    let size = Int64((try? source.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
    let free = freeBytes(volume)
    if free >= 0, size + spareBytes > free {
      throw PocketHandoffError.noSpace(needed: size, free: free)
    }
    // copyItem clones on APFS too; it is the fallback for everything clonefile refused.
    try FileManager.default.copyItem(at: source, to: destination)
  }

  static func freeBytes(_ url: URL) -> Int64 {
    let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    return values?.volumeAvailableCapacityForImportantUsage ?? -1
  }
}
