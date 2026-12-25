// The settings file the runner gives each run (`--settings`): the hand-in gate, the guard on
// Bash, what is refused outright, Claude's thinking as summaries in the run's output (the live
// view shows them), and which of the account's tool servers the run may load. A chat's has no
// gate: it hands nothing in.
import type { DriverConfig } from './config.ts';
import { DENIED, gateHook, type GateArgs } from './gate.ts';
import { bashGuardHook } from './guard.ts';

/** `allowedServers`: the tool servers the run may load (Plan desk's own among them); null for every one the account has. */
export function runSettings(o: { gate: GateArgs | null; allowedServers: string[] | null }): string {
  const settings: Record<string, unknown> = {
    permissions: { deny: DENIED },
    hooks: { PreToolUse: [...(o.gate ? [gateHook(o.gate)] : []), bashGuardHook()] },
    // Without it the stream carries a thinking block's signature only, no text.
    showThinkingSummaries: true,
  };
  if (o.allowedServers) settings.allowedMcpServers = o.allowedServers.map((serverName) => ({ serverName }));
  return JSON.stringify(settings);
}

/** The servers an account's runs may load: null for every one it has; else Plan desk's own and those it lists. */
export function allowedServersOf(driver: DriverConfig): string[] | null {
  if (!driver.mcp_servers) return null;
  return [...new Set([driver.mcp_server, ...driver.mcp_servers])];
}
