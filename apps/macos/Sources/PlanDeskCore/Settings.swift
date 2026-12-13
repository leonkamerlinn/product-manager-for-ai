import Foundation

/// How a repository's finished work is handed in: as a pull request, or on a branch on this Mac.
public enum Delivery: String, Decodable, Sendable {
  case pr, branch
}

/// What the form offers for a repository's hand-in. `remoteDecides` is `deliver` left out of the config.
public enum HandIn: Hashable, Sendable {
  case pullRequest, branch, remoteDecides

  init(_ deliver: Delivery?) {
    self =
      switch deliver {
      case .pr: .pullRequest
      case .branch: .branch
      case nil: .remoteDecides
      }
  }

  var deliver: Delivery? {
    switch self {
    case .pullRequest: .pr
    case .branch: .branch
    case .remoteDecides: nil
    }
  }
}

/// What the runner's `config` command prints: the settings in use, with the default for whatever
/// the file leaves out. Keys it does not name are skipped.
public struct SettingsReport: Decodable, Equatable, Sendable {
  /// The config file's path.
  public var file: String
  public var config: Values
  /// By repository, what its remote decides about the hand-in, whatever its own `deliver` says.
  public var remoteDelivers: [String: Delivery]
  /// Every mode the CLI has, `bypassPermissions` among them.
  public var permissionModes: [String]
  /// By account, the tool servers the runner has seen its runs load: what the window offers.
  public var serversSeen: [String: [String]]

  enum CodingKeys: String, CodingKey {
    case file, config
    case remoteDelivers = "remote_delivers"
    case permissionModes = "permission_modes"
    case serversSeen = "servers_seen"
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    file = try c.decode(String.self, forKey: .file)
    config = try c.decode(Values.self, forKey: .config)
    remoteDelivers = try c.decode([String: Delivery].self, forKey: .remoteDelivers)
    permissionModes = try c.decode([String].self, forKey: .permissionModes)
    serversSeen = try c.decodeIfPresent([String: [String]].self, forKey: .serversSeen) ?? [:]
  }

  public struct Values: Decodable, Equatable, Sendable {
    public var server: String
    public var maxActiveTasks: Int
    public var defaultProfile: String
    public var runTimeoutMinutes: Int
    /// By account name.
    public var drivers: [String: Account]
    /// By project name.
    public var repos: [String: Repository]

    enum CodingKeys: String, CodingKey {
      case server, drivers, repos
      case maxActiveTasks = "max_active_tasks"
      case defaultProfile = "default_profile"
      case runTimeoutMinutes = "run_timeout_minutes"
    }
  }

  public struct Account: Decodable, Equatable, Sendable {
    public var permissionMode: String
    public var strictMCP: Bool
    /// The tool servers its runs may load besides Plan desk's; [] for Plan desk only; nil for every one.
    public var mcpServers: [String]?
    /// The name Plan desk's own server has for this account.
    public var mcpServer: String?

    enum CodingKeys: String, CodingKey {
      case permissionMode = "permission_mode"
      case strictMCP = "strict_mcp"
      case mcpServers = "mcp_servers"
      case mcpServer = "mcp_server"
    }
  }

  public struct Repository: Decodable, Equatable, Sendable {
    public var path: String
    public var testCommand: String?
    public var deliver: Delivery?

    enum CodingKeys: String, CodingKey {
      case path, deliver
      case testCommand = "test_command"
    }
  }
}

extension SettingsReport {
  /// From the lines the command printed: the text from the first line that is "{" to the last
  /// that is "}". The app reads both of the command's streams as one, so a line of node's own may
  /// come before or after. Throws `CommandFailed` when there is no such object.
  public init(lines: [String]) throws {
    guard let first = lines.firstIndex(of: "{"), let last = lines.lastIndex(of: "}"), first < last else {
      throw CommandFailed(message: "The runner's config command did not print the settings. Build the app again with scripts/bundle.sh.")
    }
    do {
      self = try JSONDecoder().decode(Self.self, from: Data(lines[first...last].joined(separator: "\n").utf8))
    } catch {
      throw CommandFailed(
        message: "The runner's config command printed settings this app cannot read. Build the app again with scripts/bundle.sh, so the app and the runner are of the same checkout.")
    }
  }
}

/// Which of an account's tool servers its runs load.
public enum ToolServers: Equatable, Sendable {
  /// Every one the account has (the runner's default).
  case all
  /// Plan desk's own only.
  case planDeskOnly
  /// Plan desk's own and these.
  case these([String])

  init(_ account: SettingsReport.Account) {
    // strict_mcp, the older switch, is "Plan desk only": the runner gives it the last word.
    if account.strictMCP { self = .planDeskOnly; return }
    switch account.mcpServers {
    case nil: self = .all
    case let names? where names.isEmpty: self = .planDeskOnly
    case let names?: self = .these(names)
    }
  }

  /// The value of `mcp_servers` in a patch.
  var patchValue: Any {
    switch self {
    case .all, .planDeskOnly: NSNull()
    case .these(let names): names
    }
  }
}

/// The form's values. Accounts and repositories are in the order of their names.
public struct SettingsDraft: Equatable, Sendable {
  /// Plan desk's address, as typed.
  public var server: String
  public var defaultAccount: String
  public var tasksAtOnce: Int
  /// The longest one run may take, in minutes, as typed: the field shows what the draft holds,
  /// and the runner says what is wrong with it.
  public var longestRun: String
  public var accounts: [Account]
  public var repositories: [Repository]

  public struct Account: Equatable, Sendable, Identifiable {
    public let name: String
    public var permissionMode: String
    public var toolServers: ToolServers
    /// The tool servers the runner has seen this account's runs load.
    public let serversSeen: [String]
    /// Plan desk's own server, which every run loads.
    public var planDeskServer: String = "pm"

    /// The servers the window offers to tick: every one seen or listed, but not Plan desk's own.
    public var serverChoices: [String] {
      var names = Set(serversSeen)
      if case .these(let listed) = toolServers { names.formUnion(listed) }
      names.remove(planDeskServer)
      return names.sorted()
    }

    public var id: String { name }
  }

  public struct Repository: Equatable, Sendable, Identifiable {
    public let name: String
    public let path: String
    /// As typed; empty for none.
    public var testCommand: String
    public var handIn: HandIn
    /// What "as the remote decides" comes to for this repository.
    public let remoteDelivers: Delivery

    public var id: String { name }
  }

  public init(_ report: SettingsReport) {
    let config = report.config
    server = config.server
    defaultAccount = config.defaultProfile
    tasksAtOnce = config.maxActiveTasks
    longestRun = String(config.runTimeoutMinutes)
    accounts = config.drivers.keys.sorted().compactMap { name in
      config.drivers[name].map {
        Account(name: name, permissionMode: $0.permissionMode, toolServers: ToolServers($0), serversSeen: report.serversSeen[name] ?? [], planDeskServer: $0.mcpServer ?? "pm")
      }
    }
    repositories = config.repos.keys.sorted().compactMap { name in
      config.repos[name].map {
        Repository(name: name, path: $0.path, testCommand: $0.testCommand ?? "", handIn: HandIn($0.deliver), remoteDelivers: report.remoteDelivers[name] ?? .branch)
      }
    }
  }

  /// The merge patch for `set --json` holding only what differs from `loaded`, with its keys
  /// sorted and its slashes not escaped; nil when nothing differs. What somebody changed elsewhere
  /// meanwhile is not in it, so it stays.
  public func patch(from loaded: SettingsDraft) -> String? {
    var patch: [String: Any] = [:]
    if movesPlanDesk(from: loaded) { patch["server"] = Self.address(server) }
    if defaultAccount != loaded.defaultAccount { patch["default_profile"] = defaultAccount }
    if tasksAtOnce != loaded.tasksAtOnce { patch["max_active_tasks"] = tasksAtOnce }
    let minutes = Self.minutes(longestRun)
    if minutes != Self.minutes(loaded.longestRun) {
      patch["run_timeout_minutes"] =
        switch minutes {
        case .whole(let count): count
        case .other(let typed): typed
        }
    }

    var drivers: [String: Any] = [:]
    for account in accounts {
      guard let was = loaded.accounts.first(where: { $0.name == account.name }) else { continue }
      var fields: [String: Any] = [:]
      if account.permissionMode != was.permissionMode { fields["permission_mode"] = account.permissionMode }
      if account.toolServers != was.toolServers {
        // Plan desk only is the strict switch (Plan desk's server by its address); a list is by server name.
        fields["mcp_servers"] = account.toolServers.patchValue
        fields["strict_mcp"] = account.toolServers == .planDeskOnly
      }
      if !fields.isEmpty { drivers[account.name] = fields }
    }
    if !drivers.isEmpty { patch["drivers"] = drivers }

    var repos: [String: Any] = [:]
    for repository in repositories {
      guard let was = loaded.repositories.first(where: { $0.name == repository.name }) else { continue }
      var fields: [String: Any] = [:]
      // `null` puts a value back to its default: for these two, it is taken out.
      let command = Self.command(repository.testCommand)
      if command != Self.command(was.testCommand) { fields["test_command"] = command ?? NSNull() }
      if repository.handIn != was.handIn { fields["deliver"] = repository.handIn.deliver?.rawValue ?? NSNull() }
      if !fields.isEmpty { repos[repository.name] = fields }
    }
    if !repos.isEmpty { patch["repos"] = repos }

    guard !patch.isEmpty, let data = try? JSONSerialization.data(withJSONObject: patch, options: [.sortedKeys, .withoutEscapingSlashes]) else {
      return nil
    }
    return String(decoding: data, as: UTF8.self)
  }

  /// Saving would move the runner to another Plan desk: it stops what it runs.
  public func movesPlanDesk(from loaded: SettingsDraft) -> Bool {
    Self.address(server) != Self.address(loaded.server)
  }

  /// `fresh`, with what was changed here since `loaded` put onto it again. For after an add or a
  /// remove: the list of repositories is new, and what was typed is not lost.
  public func carried(from loaded: SettingsDraft, onto fresh: SettingsDraft) -> SettingsDraft {
    var next = fresh
    if server != loaded.server { next.server = server }
    if defaultAccount != loaded.defaultAccount { next.defaultAccount = defaultAccount }
    if tasksAtOnce != loaded.tasksAtOnce { next.tasksAtOnce = tasksAtOnce }
    if longestRun != loaded.longestRun { next.longestRun = longestRun }
    for account in accounts {
      guard let was = loaded.accounts.first(where: { $0.name == account.name }), let index = next.accounts.firstIndex(where: { $0.name == account.name }) else {
        continue
      }
      if account.permissionMode != was.permissionMode { next.accounts[index].permissionMode = account.permissionMode }
      if account.toolServers != was.toolServers { next.accounts[index].toolServers = account.toolServers }
    }
    for repository in repositories {
      guard let was = loaded.repositories.first(where: { $0.name == repository.name }), let index = next.repositories.firstIndex(where: { $0.name == repository.name })
      else { continue }
      if repository.testCommand != was.testCommand { next.repositories[index].testCommand = repository.testCommand }
      if repository.handIn != was.handIn { next.repositories[index].handIn = repository.handIn }
    }
    return next
  }

  /// The modes the window offers an account: all but bypassPermissions, and `current` when it is
  /// not one of those (an account whose file says bypassPermissions shows it; nobody else can pick it).
  public static func permissionChoices(of modes: [String], current: String) -> [String] {
    let offered = modes.filter { $0 != "bypassPermissions" }
    return offered.contains(current) ? offered : offered + [current]
  }

  /// An address as the runner keeps one: no spaces around it, no slash at its end.
  private static func address(_ typed: String) -> String {
    var address = Substring(typed.trimmingCharacters(in: .whitespacesAndNewlines))
    while address.hasSuffix("/") { address.removeLast() }
    return String(address)
  }

  /// Minutes as typed: a whole number, or text that is none. The text goes to the runner as it
  /// is, and the runner refuses it with its own sentence.
  private enum Minutes: Equatable {
    case whole(Int)
    case other(String)
  }

  private static func minutes(_ typed: String) -> Minutes {
    let typed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    return Int(typed).map(Minutes.whole) ?? .other(typed)
  }

  /// A command as the runner keeps one; nil for none.
  private static func command(_ typed: String) -> String? {
    let command = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    return command.isEmpty ? nil : command
  }
}
