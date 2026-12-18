// Authorization rules are transport-independent. Never infer profile permissions
// from presentation, cached tool lists, UI selections or Skill contents.
import { fail } from './config.mjs';

export const profileAllows = (profile, id) => !profile || profile.scope === 'all' ||
  (profile.scope === 'selected' && profile.servers.includes(id));

export function profileAllowsTool(profile, id, name) {
  if (!profileAllows(profile, id)) return false;
  const grants = profile?.toolGrants;
  return !grants || !Object.hasOwn(grants, id) || grants[id].includes(name);
}

export function accessRules({ scope, servers, toolMode, toolGrants, skillIds }) {
  return { scope, servers, toolMode, toolGrants, skillIds };
}

export function validateToolGrants(profile, servers, previous) {
  for (const [id, names] of Object.entries(profile.toolGrants)) {
    const source = servers.find(s => s.id === id);
    const old = Object.hasOwn(previous?.toolGrants || {}, id) ? previous.toolGrants[id] : null;
    if (!source && !old) throw fail('Unknown connection in profile tool grants.');
    // Preserve saved restrictions during upstream outages and global revocation.
    if (names.some(name => !old?.includes(name) && !source?.allowlist.includes(name))) {
      throw fail('Approve tools globally before selecting them in a profile.');
    }
  }
}

export function currentProfile(config, profile) {
  // null denotes the authenticated main endpoint; undefined denotes revoked access.
  if (profile === null) return null;
  if (!profile) return undefined;
  return config.profiles.find(p => p.id === profile.id && p.token === profile.token &&
    p.toolMode === profile.toolMode);
}

export function drifted(server, tool) {
  const locked = server.approvedHashes?.[tool.name];
  return Boolean(server.allowlist.includes(tool.name) && locked && tool.schemaHash && locked !== tool.schemaHash);
}

// A stable reason code lets the admin API explain denials without leaking the
// catalog through the client API. Calls still require a live validated schema.
export function toolDecision(config, profile, server, tool, mode = profile?.toolMode) {
  if (profile === undefined || !server || !profileAllows(profile, server.id)) return 'outside_scope';
  if (!server.enabled) return 'disabled';
  if (!server.allowlist.includes(tool.name)) return 'not_approved';
  if (!profileAllowsTool(profile, server.id, tool.name)) return 'excluded';
  if ((mode === 'direct' || config.settings.strictSchemaDrift !== false) && drifted(server, tool)) return 'drifted';
  return 'allowed';
}

export function skillDecision(config, profile, id) {
  if (!profile?.skillIds.includes(id)) return 'unassigned';
  const grant = config.skillApprovals[id];
  if (!grant) return 'not_approved';
  if (grant.frozen) return 'changed';
  if (grant.server) {
    if (!profileAllows(profile, grant.server)) return 'outside_scope';
    if (!config.servers.some(s => s.id === grant.server && s.enabled)) return 'disabled';
  }
  return 'allowed';
}
