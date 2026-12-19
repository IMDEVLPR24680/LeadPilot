import { ALL_PERMISSIONS, PermissionKey } from './permissions';

export const SYSTEM_ROLES = ['super_admin', 'admin', 'campaign_manager', 'sales_staff', 'viewer'] as const;
export type SystemRoleSlug = (typeof SYSTEM_ROLES)[number];

export type DataScope = 'all' | 'group' | 'assigned_only';

export interface SystemRoleDefinition {
  slug: SystemRoleSlug;
  name: string;
  description: string;
  dataScope: DataScope;
  permissions: PermissionKey[];
}

const reads = ALL_PERMISSIONS.filter((p) => p.endsWith(':read'));

export const SYSTEM_ROLE_DEFINITIONS: SystemRoleDefinition[] = [
  {
    slug: 'super_admin',
    name: 'Super Admin',
    description: 'Full access, including roles and security settings.',
    dataScope: 'all',
    permissions: [...ALL_PERMISSIONS],
  },
  {
    slug: 'admin',
    name: 'Admin',
    description: 'Runs the platform day to day. Cannot change roles or security settings.',
    dataScope: 'all',
    permissions: ALL_PERMISSIONS.filter((p) => p !== 'roles:manage' && p !== 'security:manage'),
  },
  {
    slug: 'campaign_manager',
    name: 'Campaign Manager',
    description: 'Builds and runs campaigns and works the inbox.',
    dataScope: 'all',
    permissions: [
      'leads:read',
      'leads:create',
      'leads:update',
      'leads:import',
      'leads:export',
      'sources:read',
      'templates:read',
      'templates:manage',
      'campaigns:read',
      'campaigns:manage',
      'campaigns:launch',
      'suppression:read',
      'conversations:read',
      'conversations:reply',
      'conversations:takeover',
      'crm:read',
      'crm:update',
      'crm:assign',
      'automation:read',
      'automation:manage',
      'analytics:read',
    ],
  },
  {
    slug: 'sales_staff',
    name: 'Sales Staff',
    description: 'Works the qualified leads assigned to them.',
    dataScope: 'assigned_only',
    permissions: ['leads:read', 'conversations:read', 'conversations:reply', 'conversations:takeover', 'crm:read', 'crm:update'],
  },
  {
    slug: 'viewer',
    name: 'Viewer',
    description: 'Read-only access, excluding security and audit.',
    dataScope: 'all',
    permissions: reads.filter((p) => p !== 'audit:read' && p !== 'security:read'),
  },
];

/** Roles that must use 2FA by default. Editable in security settings. */
export const DEFAULT_2FA_REQUIRED_ROLES: SystemRoleSlug[] = ['super_admin', 'admin'];
