import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { RequestContext } from '../common/context/request-context';
import { writeEvent } from '../automation/write-event';

/** Fields stored as AES-256-GCM ciphertext. Keep in sync with `/// @encrypted` in schema.prisma. */
export const ENCRYPTED_FIELDS: Record<string, readonly string[]> = {
  User: ['email'],
  TwofaSecret: ['secret'],
  Company: ['email', 'phoneE164'],
  Contact: ['name', 'email', 'phoneE164'],
  Message: ['body'],
  ProviderEvent: ['payload'],
  Conversation: ['aiDraft'],
  CrmLead: ['handoverSummary', 'notes'],
  CrmNote: ['body'],
  CrmConnector: ['config'],
};

/** Never written to audit_logs in clear. Encrypted fields are added automatically. */
const ALWAYS_REDACT = new Set([
  'passwordHash',
  'refreshTokenHash',
  'secret',
  'recoveryCodes',
  'emailHash',
  'phoneHash',
  'valueHash',
]);

const WRITE_OPS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany']);
const SINGLE_ROW_WITH_BEFORE = new Set(['update', 'upsert', 'delete']);

/** Models whose writes are not audited by the generic layer. */
// Notifications are UI state (read/unread); the events behind them are audited where they happen.
// Provider events are themselves a log of what providers told us.
// Outbox rows, rule-run records and metric roll-ups are logs themselves.
const UNAUDITED_MODELS = new Set(['AuditLog', 'Notification', 'ProviderEvent', 'AutomationEvent', 'AutomationRun', 'MetricDaily']);

const logger = new Logger('PrismaAudit');

function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

function encryptData(crypto: FieldCrypto, fields: readonly string[], data: unknown): void {
  if (!data || typeof data !== 'object') return;
  if (Array.isArray(data)) {
    data.forEach((row) => encryptData(crypto, fields, row));
    return;
  }
  const record = data as Record<string, unknown>;
  for (const field of fields) {
    const value = record[field];
    if (typeof value === 'string') {
      record[field] = crypto.encrypt(value);
    } else if (value && typeof value === 'object' && typeof (value as { set?: unknown }).set === 'string') {
      (value as { set: string }).set = crypto.encrypt((value as { set: string }).set);
    }
  }
}

function encryptArgs(crypto: FieldCrypto, model: string, operation: string, args: Record<string, unknown>): void {
  const fields = ENCRYPTED_FIELDS[model];
  if (!fields) return;
  if (operation === 'upsert') {
    encryptData(crypto, fields, args.create);
    encryptData(crypto, fields, args.update);
  } else {
    encryptData(crypto, fields, args.data);
  }
}

/** Decrypts every `enc:v1:` string in a result, including nested relations. */
export function decryptDeep<T>(crypto: FieldCrypto, value: T): T {
  if (typeof value === 'string') {
    return (FieldCrypto.isEncrypted(value) ? crypto.decrypt(value) : value) as T;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = decryptDeep(crypto, value[i]);
    return value;
  }
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value) && !(value instanceof Prisma.Decimal)) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) record[key] = decryptDeep(crypto, record[key]);
  }
  return value;
}

/** Makes a value safe for audit_logs: redacts secrets/PII and turns BigInt and Decimal into strings. */
export function redactForAudit(model: string, value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  const encrypted = new Set(ENCRYPTED_FIELDS[model] ?? []);
  const seen = new WeakSet<object>();
  const walk = (v: unknown, key?: string): unknown => {
    if (key && (ALWAYS_REDACT.has(key) || encrypted.has(key))) return v === null || v === undefined ? v : '[redacted]';
    if (typeof v === 'bigint') return v.toString();
    if (Prisma.Decimal.isDecimal(v)) return (v as Prisma.Decimal).toString();
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(value) as Prisma.InputJsonValue;
}

/**
 * Rule-engine events for leads (brief §6.5), from every code path that writes companies:
 * lead.created on create, lead.categorised when the industry is set or changes.
 */
async function emitLeadEvents(base: PrismaClient, operation: string, args: Record<string, unknown>, before: unknown, result: unknown): Promise<void> {
  try {
    const after = result as { id?: string; industryId?: string | null } | null;
    if ((operation === 'create' || operation === 'upsert') && after?.id) {
      const existed = operation === 'upsert' && before;
      if (!existed) await writeEvent(base, 'lead.created', { companyId: after.id });
      if (after.industryId && (!existed || (before as { industryId?: string | null }).industryId !== after.industryId)) {
        await writeEvent(base, 'lead.categorised', { companyId: after.id });
      }
      return;
    }
    if (operation === 'update' && after?.id && after.industryId && (before as { industryId?: string | null } | undefined)?.industryId !== after.industryId) {
      await writeEvent(base, 'lead.categorised', { companyId: after.id });
      return;
    }
    if (operation === 'updateMany') {
      const data = args.data as { industryId?: unknown } | undefined;
      const where = args.where as { id?: string | { in?: string[] } } | undefined;
      if (typeof data?.industryId !== 'string') return;
      const ids = typeof where?.id === 'string' ? [where.id] : (where?.id?.in ?? []);
      for (const id of ids) await writeEvent(base, 'lead.categorised', { companyId: id });
    }
  } catch (err) {
    logger.error({ err, operation }, 'Failed to record a lead event');
  }
}

function entityIdOf(result: unknown, where: unknown): string | undefined {
  const pick = (o: unknown): string | undefined => {
    if (!o || typeof o !== 'object') return undefined;
    const rec = o as Record<string, unknown>;
    if (typeof rec.id === 'string' || typeof rec.id === 'bigint' || typeof rec.id === 'number') return String(rec.id);
    if (typeof rec.userId === 'string' && typeof rec.groupId === 'string') return `${rec.userId}:${rec.groupId}`;
    if (typeof rec.roleId === 'string' && typeof rec.permissionId === 'string') return `${rec.roleId}:${rec.permissionId}`;
    if (typeof rec.campaignId === 'string' && typeof rec.contactId === 'string') return `${rec.campaignId}:${rec.contactId}`;
    if (typeof rec.userId === 'string') return rec.userId;
    if (typeof rec.key === 'string') return rec.key;
    return undefined;
  };
  return pick(result) ?? pick(where);
}

const ACTION_BY_OP: Record<string, string> = {
  create: 'create',
  createMany: 'create_many',
  createManyAndReturn: 'create_many',
  update: 'update',
  updateMany: 'update_many',
  updateManyAndReturn: 'update_many',
  upsert: 'upsert',
  delete: 'delete',
  deleteMany: 'delete_many',
};

/**
 * Builds the application Prisma client:
 *  1. encrypts configured PII fields on write and decrypts every result;
 *  2. writes an audit_logs row for every write, with before/after snapshots
 *     for single-row update/upsert/delete and the actor from RequestContext.
 *
 * The audit row is written with the base client right after the write
 * succeeds. It is not part of the caller's transaction: a write inside a
 * transaction that later rolls back still leaves its audit row, which records
 * the attempt. A failed audit insert is logged and does not fail the request.
 */
export function createAppPrisma(base: PrismaClient, crypto: FieldCrypto) {
  return base.$extends({
    name: 'leadpilot-encryption-audit',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const isWrite = WRITE_OPS.has(operation);
          if (isWrite) encryptArgs(crypto, model, operation, args as Record<string, unknown>);

          const audited = isWrite && !UNAUDITED_MODELS.has(model);
          const where = (args as { where?: unknown }).where;
          let before: unknown;
          if (audited && SINGLE_ROW_WITH_BEFORE.has(operation) && where) {
            try {
              const delegate = (base as unknown as Record<string, { findUnique: (a: unknown) => Promise<unknown> }>)[
                delegateName(model)
              ];
              before = await delegate?.findUnique({ where });
            } catch {
              before = undefined;
            }
          }

          const result = await query(args);

          if (audited) {
            const ctx = RequestContext.get();
            const isBulk = !SINGLE_ROW_WITH_BEFORE.has(operation) && operation !== 'create';
            const after =
              operation === 'delete'
                ? undefined
                : isBulk
                  ? { count: (result as { count?: number })?.count ?? (Array.isArray(result) ? result.length : undefined), where }
                  : result;
            try {
              await base.auditLog.create({
                data: {
                  actorType: ctx?.actor?.type ?? 'system',
                  actorId: ctx?.actor?.id ?? null,
                  action: ACTION_BY_OP[operation] ?? operation,
                  entity: model,
                  entityId: isBulk ? null : (entityIdOf(result, where) ?? null),
                  beforeJson: redactForAudit(model, before),
                  afterJson: redactForAudit(model, after),
                  ip: ctx?.ip ?? null,
                  requestId: ctx?.requestId ?? null,
                },
              });
            } catch (err) {
              logger.error({ err, model, operation }, 'Failed to write audit log');
            }
          }

          if (model === 'Company' && isWrite) await emitLeadEvents(base, operation, args as Record<string, unknown>, before, result);

          return decryptDeep(crypto, result);
        },
      },
    },
  });
}

export type AppPrismaClient = ReturnType<typeof createAppPrisma>;
