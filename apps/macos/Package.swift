// swift-tools-version: 6.2
import Foundation
import PackageDescription

// With the command line tools selected and no Xcode (`xcode-select -p`), SwiftPM 6.4 leaves the
// folder of Swift Testing's macros out of every other build of the tests, and that build fails
// with "plugin for module 'TestingMacros' not found". Naming the folder makes `swift test` steady.
// With Xcode's toolchain nothing is added.
let developerFolder =
  ProcessInfo.processInfo.environment["DEVELOPER_DIR"]
  ?? (try? FileManager.default.destinationOfSymbolicLink(atPath: "/var/db/xcode_select_link")) ?? ""
let testingMacros = "/Library/Developer/CommandLineTools/usr/lib/swift/host/plugins/testing"
let testSettings: [SwiftSetting] =
  developerFolder.hasPrefix("/Library/Developer/CommandLineTools") && FileManager.default.fileExists(atPath: testingMacros)
  ? [.unsafeFlags(["-plugin-path", testingMacros])] : []

// The menu bar app for the runner. It reads the runner's status file and edits its config file;
// it never talks to Plan desk itself. `scripts/bundle.sh` wraps the product into PlanDesk.app.
let package = Package(
  name: "PlanDesk",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "PlanDesk", targets: ["PlanDesk"])
  ],
  targets: [
    .target(
      name: "PlanDeskCore",
      swiftSettings: [.enableUpcomingFeature("NonisolatedNonsendingByDefault")]
    ),
    .executableTarget(
      name: "PlanDesk",
      dependencies: ["PlanDeskCore"],
      swiftSettings: [
        .defaultIsolation(MainActor.self),
        .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
      ]
    ),
    .testTarget(
      name: "PlanDeskCoreTests",
      dependencies: ["PlanDeskCore"],
      resources: [.copy("Fixtures")],
      swiftSettings: testSettings
    ),
  ]
)
