import { z } from 'zod';

// ── Primitives ───────────────────────────────────────────────────────────────

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address' }));

export const uuidSchema = z.uuid();

/** Password strength is checked server-side against the live policy; this is the hard floor. */
export const passwordSchema = z.string().min(8).max(128);

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app');

/** Recovery codes look like `abcde-fghij`. */
export const recoveryCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]{5}-[a-z0-9]{5}$/, 'Recovery codes look like abcde-12345');

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(200).optional(),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  /** True when `total` stopped counting at a cap (lead list: 10,000); narrow with filters. */
  totalCapped?: boolean;
}

// ── Auth ─────────────────────────────────────────────────────────────────────

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const verify2faSchema = z.object({
  challengeToken: z.string().min(10),
  code: z.union([totpCodeSchema, recoveryCodeSchema]),
});
export type Verify2faInput = z.infer<typeof verify2faSchema>;

export const challengeOnlySchema = z.object({ challengeToken: z.string().min(10) });

export const forcedEnable2faSchema = z.object({
  challengeToken: z.string().min(10),
  code: totpCodeSchema,
});

export const enable2faSchema = z.object({ code: totpCodeSchema });
export const disable2faSchema = z.object({ password: z.string().min(1), code: totpCodeSchema });
export const regenerateRecoverySchema = z.object({ code: totpCodeSchema });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1),
    newPassword: passwordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'The new password must differ from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** What POST /auth/login and /auth/2fa/verify return. */
export type LoginResult =
  | { status: 'ok'; user: MeResponse; accessToken: string; expiresIn: number }
  | { status: 'mfa_required'; challengeToken: string }
  | { status: 'mfa_setup_required'; challengeToken: string };

export interface MeResponse {
  id: string;
  email: string;
  name: string;
  role: { id: string; name: string; slug: string; dataScope: string };
  permissions: string[];
  twofaEnabled: boolean;
  mustChangePassword: boolean;
}

export interface TwofaSetupResponse {
  otpauthUrl: string;
  qrDataUrl: string;
  secret: string;
}

// ── Users ────────────────────────────────────────────────────────────────────

export const createUserSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1).max(120),
  roleId: uuidSchema,
  temporaryPassword: passwordSchema,
  groupIds: z.array(uuidSchema).default([]),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    roleId: uuidSchema,
    groupIds: z.array(uuidSchema),
  })
  .partial();
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const resetPasswordSchema = z.object({ temporaryPassword: passwordSchema });

export const listUsersQuerySchema = paginationQuerySchema.extend({
  roleId: uuidSchema.optional(),
  status: z.enum(['active', 'disabled', 'invited']).optional(),
});

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  status: 'active' | 'disabled' | 'invited';
  role: { id: string; name: string; slug: string };
  groups: { id: string; name: string }[];
  twofaEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

// ── Roles & groups ───────────────────────────────────────────────────────────

const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(50)
  .regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and underscores');

export const createRoleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  slug: slugSchema,
  description: z.string().trim().max(300).optional(),
  dataScope: z.enum(['all', 'group', 'assigned_only']).default('all'),
  permissions: z.array(z.string()).default([]),
});
export const updateRoleSchema = createRoleSchema.omit({ slug: true, permissions: true }).partial();
export const setRolePermissionsSchema = z.object({ permissions: z.array(z.string()) });

export interface RoleMatrix {
  permissions: { key: string; resource: string; action: string; description: string | null }[];
  roles: { id: string; name: string; slug: string; isSystem: boolean; permissions: string[] }[];
}

export const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional(),
  industryId: uuidSchema.nullable().optional(),
});
export const updateGroupSchema = createGroupSchema.partial();
export const setGroupMembersSchema = z.object({ userIds: z.array(uuidSchema) });

// ── Security ─────────────────────────────────────────────────────────────────

export const securitySettingsSchema = z.object({
  passwordMinLength: z.number().int().min(8).max(128),
  passwordHistoryCount: z.number().int().min(0).max(24),
  lockoutThreshold: z.number().int().min(3).max(20),
  lockoutMinutes: z.number().int().min(1).max(1440),
  require2faRoles: z.array(z.string()),
  /** Leads not contacted or qualified are deleted this many days after collection. */
  leadRetentionDays: z.number().int().min(30).max(3650),
  /** Audit log rows older than this are dropped, a month at a time (P6). */
  auditRetentionMonths: z.number().int().min(12).max(120),
  /** Raw provider webhook payloads (SES, Meta) older than this are deleted. */
  webhookRetentionDays: z.number().int().min(30).max(3650),
  /** Automation outbox rows, once read, are deleted after this many days. */
  automationEventRetentionDays: z.number().int().min(7).max(365),
});
export type SecuritySettings = z.infer<typeof securitySettingsSchema>;

export const DEFAULT_SECURITY_SETTINGS: SecuritySettings = {
  passwordMinLength: 12,
  passwordHistoryCount: 5,
  lockoutThreshold: 5,
  lockoutMinutes: 15,
  require2faRoles: ['super_admin', 'admin'],
  leadRetentionDays: 730,
  auditRetentionMonths: 24,
  webhookRetentionDays: 90,
  automationEventRetentionDays: 30,
};

export const auditQuerySchema = z.object({
  cursor: z.coerce.bigint().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  actorId: z.string().optional(),
  entity: z.string().max(60).optional(),
  entityId: z.string().max(100).optional(),
  action: z.string().max(60).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export interface AuditLogItem {
  id: string;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  beforeJson: unknown;
  afterJson: unknown;
  ip: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface SessionItem {
  id: string;
  userId: string;
  userName?: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}
