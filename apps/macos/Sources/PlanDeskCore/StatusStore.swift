import Foundation

/// Reads the runner's status file, and tells when what it says changes.
public struct StatusStore: Sendable {
  /// The runner's folder: `~/.plandesk`, or `PLANDESK_HOME`.
  public let home: URL

  public init(home: URL) {
    self.home = home
  }

  public var file: URL { home.appending(path: "status.json") }

  /// What the file says now. A runner that stopped cleanly removed it; one that was killed left it to grow old.
  public func read(now: Date = .now) -> RunnerState {
    guard let data = try? Data(contentsOf: file), let status = try? RunnerStatus(json: data), status.isFresh(at: now) else {
      return .notRunning
    }
    return .running(status)
  }

  /// The state now, and then each change of it.
  public func states(every interval: Duration = .seconds(2)) -> AsyncStream<RunnerState> {
    changes(every: interval) { read() }
  }
}

/// What `read` gives now, and then each time it gives something else.
///
/// The files are read again and again rather than watched for a change: the runner replaces them by
/// a rename, the folder may not be there yet, and a status that is only growing old changes nothing
/// on disk while it stops being true.
func changes<Value: Equatable & Sendable>(every interval: Duration, _ read: @escaping @Sendable () -> Value) -> AsyncStream<Value> {
  AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
    let reading = Task {
      var last: Value?
      while !Task.isCancelled {
        let value = read()
        if value != last {
          continuation.yield(value)
          last = value
        }
        try? await Task.sleep(for: interval)
      }
      continuation.finish()
    }
    continuation.onTermination = { _ in reading.cancel() }
  }
}
