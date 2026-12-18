/**
 * The app's destination registry — one description of every place it can go, from which the expanded
 * rail, the collapsed rail, the phone tab bar and the More list are all derived. Paths are root
 * paths (VS-456) and carry `$ws` where the destination is workspace-scoped.
 *
 * This module is pure so the rail, the highlighting rule and the scope rule can be tested without a
 * router or a browser.
 */
export type V2GlyphName =
  | 'needs'
  | 'live'
  | 'incidents'
  | 'map'
  | 'runs'
  | 'scheduled'
  | 'settings'
  | 'chats'
  | 'chat'
  | 'work'
  | 'employees'
  | 'roles'
  | 'knowledge'
  | 'plugin'
  /** The phone More control, which is a menu rather than a destination (VS-420). */
  | 'more'
  /** The daemon update entry, which is a fact about the daemon rather than a destination (VS-421). */
  | 'update';

export interface V2Dest {
  key: string;
  label: string;
  glyph: V2GlyphName;
  scopeKind: 'everywhere' | 'workspace';
  /** A root path; `$ws` where workspace-scoped. */
  path: string;
  /** Which one-source count the row carries, if any. */
  count?: 'needs' | 'live' | 'incidents';
  /** A kept-V1 screen the desktop rail also carries; the rest stay in More only (VS-384). */
  rail?: boolean;
}

/** Everywhere: the daemon-wide destinations, above the workspace groups (HANDOFF §4). */
export const V2_EVERYWHERE: V2Dest[] = [
  { key: 'global-needs', label: 'Needs you', glyph: 'needs', scopeKind: 'everywhere', path: '/needs', count: 'needs' },
  { key: 'global-live', label: 'Live', glyph: 'live', scopeKind: 'everywhere', path: '/live', count: 'live' },
  { key: 'global-incidents', label: 'Incidents', glyph: 'incidents', scopeKind: 'everywhere', path: '/incidents', count: 'incidents' },
  { key: 'global-map', label: 'Map', glyph: 'map', scopeKind: 'everywhere', path: '/map' },
  { key: 'global-runs', label: 'Runs', glyph: 'runs', scopeKind: 'everywhere', path: '/runs' },
  { key: 'global-scheduled', label: 'Scheduled', glyph: 'scheduled', scopeKind: 'everywhere', path: '/scheduled' },
  { key: 'global-settings', label: 'Settings', glyph: 'settings', scopeKind: 'everywhere', path: '/settings' },
];

/** A workspace's own sections (HANDOFF §4). Work replaces the old Board. */
export const V2_WORKSPACE: V2Dest[] = [
  { key: 'ws-chat', label: 'Chat', glyph: 'chat', scopeKind: 'workspace', path: '/w/$ws/chat' },
  { key: 'ws-needs', label: 'Needs you', glyph: 'needs', scopeKind: 'workspace', path: '/w/$ws/needs', count: 'needs' },
  { key: 'ws-work', label: 'Work', glyph: 'work', scopeKind: 'workspace', path: '/w/$ws/work' },
  { key: 'ws-employees', label: 'Employees', glyph: 'employees', scopeKind: 'workspace', path: '/w/$ws/employees' },
  { key: 'ws-roles', label: 'Roles', glyph: 'roles', scopeKind: 'workspace', path: '/w/$ws/roles' },
  { key: 'ws-knowledge', label: 'Knowledge', glyph: 'knowledge', scopeKind: 'workspace', path: '/w/$ws/knowledge' },
];

/**
 * The V1 screens captain kept that the design's rail leaves out. They are not rail rows by default;
 * the More list (desktop and phone) and their owning screens reach them, and each keeps its own
 * route. The knowledge graph and explorer are *not* here: they are reachable only as the Knowledge
 * screen's Graph and Explorer tabs (VS-371), with the rail's Knowledge row highlighted. The ones
 * marked `rail` are carried by the desktop rail too (VS-384).
 */
export const V2_KEPT: V2Dest[] = [
  { key: 'global-chats', label: 'Chats', glyph: 'chats', scopeKind: 'everywhere', path: '/chats', rail: true },
  { key: 'ws-usage', label: 'Usage', glyph: 'runs', scopeKind: 'workspace', path: '/w/$ws/usage', rail: true },
  { key: 'ws-changelog', label: 'Changelog', glyph: 'scheduled', scopeKind: 'workspace', path: '/w/$ws/changelog', rail: true },
];

/**
 * The desktop rail's Everywhere group: the design's global rows plus the kept Chats entry, placed
 * after Live as in V1 (VS-384). The phone tab bar and More list read `V2_EVERYWHERE`/`V2_KEPT`.
 */
export const V2_RAIL_EVERYWHERE: V2Dest[] = [
  ...V2_EVERYWHERE.slice(0, 2),
  ...V2_KEPT.filter((d) => d.rail && d.scopeKind === 'everywhere'),
  ...V2_EVERYWHERE.slice(2),
];

/** A workspace group in the desktop rail: its own sections plus the kept Usage and Changelog. */
export const V2_RAIL_WORKSPACE: V2Dest[] = [
  ...V2_WORKSPACE,
  ...V2_KEPT.filter((d) => d.rail && d.scopeKind === 'workspace'),
];

export type V2Scope = { kind: 'everywhere' } | { kind: 'workspace'; ws: string };

/** The workspace named in a `/w/<ws>…` path, or `null` for an Everywhere path. */
export function workspaceFromV2Path(pathname: string): string | null {
  const m = /^\/w\/([^/]+)(?:\/|$)/.exec(pathname);
  return m ? decodeURIComponent(m[1] ?? '') : null;
}

/** The single highlighted row for an app path. Drill-downs map to the destination that owns them. */
export function activeNavKey(pathname: string): string | null {
  const m = /^\/w\/([^/]+)\/?(.*)$/.exec(pathname);
  if (m) {
    const rest = m[2] ?? '';
    const [section = '', second = ''] = rest.split('/');
    switch (section) {
      case '':
      case 'needs':
        return 'ws-needs';
      case 'chat':
        return 'ws-chat';
      case 'work':
      case 'board':
      case 'tickets':
        return 'ws-work';
      case 'employees':
        return 'ws-employees';
      case 'roles':
      case 'workers':
        return 'ws-roles';
      case 'knowledge':
      case 'artifacts':
        return 'ws-knowledge';
      case 'usage':
        return 'ws-usage';
      case 'changelog':
        return 'ws-changelog';
      case 'p':
        return `project:${second}`;
      case 'plugins':
        return `plugin:${second}`;
      default:
        return 'ws-work';
    }
  }
  if (/^\/runs\/[^/]+$/.test(pathname)) return 'global-runs';
  switch (pathname) {
    case '/needs':
      return 'global-needs';
    case '/live':
      return 'global-live';
    case '/incidents':
      return 'global-incidents';
    case '/map':
      return 'global-map';
    case '/runs':
      return 'global-runs';
    case '/scheduled':
      return 'global-scheduled';
    case '/settings':
      return 'global-settings';
    case '/chats':
      return 'global-chats';
    default:
      return null;
  }
}

/** A destination's address, filling `$ws` from the current scope. */
export function v2Href(dest: V2Dest, scope: V2Scope, fallbackWs = ''): string {
  const ws = scope.kind === 'workspace' ? scope.ws : fallbackWs;
  // With no workspace to name, a workspace-scoped destination cannot build `/w//…`; onboarding is
  // where a workspace is created, so that is where it points (VS-353).
  if (!ws && dest.scopeKind === 'workspace') return '/onboarding';
  return dest.path.replace('$ws', encodeURIComponent(ws));
}

export const V2_WORK_PATH = '/w/$ws/work';
export const V2_PROJECT_PATH = '/w/$ws/p/$project';

/** The project row key, so a project page highlights that project's own rail row. */
export function projectRowKey(slug: string): string {
  return `project:${slug}`;
}
