import Foundation
import Testing

/// The status file of the runner's own tests (tests/runner-client.test.ts), as the runner wrote it.
func fixture(_ name: String) throws -> Data {
  let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
  return try Data(contentsOf: url)
}

/// A time as the runner writes one.
func time(_ iso: String) throws -> Date {
  try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso)
}

/// A folder of its own for one test, removed when the test is over.
final class Folder {
  let url: URL

  init() throws {
    url = FileManager.default.temporaryDirectory.appending(path: "plandesk-tests-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  }

  deinit {
    try? FileManager.default.removeItem(at: url)
  }

  func file(_ name: String) -> URL { url.appending(path: name) }

  func write(_ text: String, to name: String) throws {
    try Data(text.utf8).write(to: file(name))
  }

  func text(_ name: String) throws -> String {
    try String(contentsOf: file(name), encoding: .utf8)
  }

  /// A program that stands in for one the app starts: a shell script with this body.
  func program(_ name: String, _ body: String) throws -> URL {
    try write("#!/bin/sh\n\(body)\n", to: name)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file(name).path)
    return file(name)
  }
}
