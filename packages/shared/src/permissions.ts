/**
 * Permission catalogue. A permission key is `<resource>:<action>`.
 * Adding a key here and re-running the seed makes it available to the API
 * guard, the permission matrix UI and the Super Admin role.
 */
export const PERMISSION_CATALOGUE = {
  users: ['read', 'create', 'update', 'delete'],
  roles: ['read', 'manage'],
  groups: ['read', 'manage'],
  security: ['read', 'manage'],
  audit: ['read'],
  leads: ['read', 'create', 'update', 'delete', 'import', 'export'],
  industries: ['manage'],
  privacy: ['manage'],
  sources: ['read', 'manage'],
  templates: ['read', 'manage'],
  campaigns: ['read', 'manage', 'launch'],
  conversations: ['read', 'reply', 'takeover'],
  suppression: ['read', 'manage'],
  channels: ['manage'],
  crm: ['read', 'update', 'assign'],
  cro: ['manage'],
  automation: ['read', 'manage'],
  analytics: ['read'],
} as const;

type Catalogue = typeof PERMISSION_CATALOGUE;
export type PermissionResource = keyof Catalogue;
export type PermissionKey = {
  [R in PermissionResource]: `${R}:${Catalogue[R][number]}`;
}[PermissionResource];

export const ALL_PERMISSIONS: PermissionKey[] = (
  Object.entries(PERMISSION_CATALOGUE) as [PermissionResource, readonly string[]][]
).flatMap(([resource, actions]) => actions.map((a) => `${resource}:${a}` as PermissionKey));

export const PERMISSION_DESCRIPTIONS: Partial<Record<PermissionKey, string>> = {
  'users:read': 'View users',
  'users:create': 'Create users',
  'users:update': 'Edit, disable and reset users',
  'users:delete': 'Delete users',
  'roles:read': 'View roles and the permission matrix',
  'roles:manage': 'Create, edit and delete roles and their permissions',
  'groups:read': 'View groups',
  'groups:manage': 'Create, edit and delete groups and members',
  'security:read': 'View security settings and all sessions',
  'security:manage': 'Change security settings, reset 2FA, revoke any session',
  'audit:read': 'View the audit log',
  'leads:read': 'View leads',
  'leads:create': 'Create leads',
  'leads:update': 'Edit and re-categorise leads',
  'leads:delete': 'Delete leads',
  'leads:import': 'Import leads from CSV',
  'leads:export': 'Export leads to CSV',
  'industries:manage': 'Add industries and edit their keywords',
  'privacy:manage': 'Handle data-subject export and erasure requests',
  'sources:read': 'View sources and extraction jobs',
  'sources:manage': 'Manage sources and run extraction jobs',
  'templates:read': 'View templates',
  'templates:manage': 'Manage templates',
  'campaigns:read': 'View campaigns',
  'campaigns:manage': 'Create and edit campaigns',
  'campaigns:launch': 'Launch, pause and resume campaigns',
  'suppression:read': 'View the suppression list',
  'suppression:manage': 'Add and remove suppression entries',
  'channels:manage': 'Sending settings, domains, WhatsApp numbers, consent rules and opt-out keywords',
  'conversations:read': 'View conversations',
  'conversations:reply': 'Reply in conversations',
  'conversations:takeover': 'Take over a conversation from the CRO agent',
  'crm:read': 'View qualified leads',
  'crm:update': 'Move qualified leads through stages and add notes',
  'crm:assign': 'Assign qualified leads and set up the CRM connector',
  'cro:manage': 'CRO agent settings, knowledge base and playbook',
  'automation:read': 'View automation rules',
  'automation:manage': 'Manage automation rules',
  'analytics:read': 'View analytics',
};

export function hasPermission(granted: readonly string[], required: PermissionKey | PermissionKey[]): boolean {
  const req = Array.isArray(required) ? required : [required];
  return req.every((p) => granted.includes(p));
}
