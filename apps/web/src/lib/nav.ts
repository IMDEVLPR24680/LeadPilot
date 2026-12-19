import type { PermissionKey } from '@leadpilot/shared';
import {
  Activity,
  Ban,
  Bot,
  FlaskConical,
  Send,
  BarChart3,
  Building2,
  ClipboardCheck,
  FileLock2,
  Tags,
  FileText,
  History,
  KeyRound,
  Laptop,
  LayoutDashboard,
  type LucideIcon,
  Megaphone,
  MessagesSquare,
  MonitorSmartphone,
  Settings2,
  ShieldCheck,
  Trophy,
  Users,
  UsersRound,
  Workflow,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown only when every listed permission is held. */
  permissions?: PermissionKey[];
  /** Phase that delivers the page. */
  phase?: number;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  {
    title: 'Overview',
    items: [{ href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    title: 'Growth',
    items: [
      { href: '/leads', label: 'Leads', icon: Building2, permissions: ['leads:read'] },
      { href: '/leads/review', label: 'Review queue', icon: ClipboardCheck, permissions: ['leads:read'] },
      { href: '/sources', label: 'Sources & jobs', icon: Activity, permissions: ['sources:read'] },
      { href: '/templates', label: 'Templates', icon: FileText, permissions: ['templates:read'] },
      { href: '/campaigns', label: 'Campaigns', icon: Megaphone, permissions: ['campaigns:read'] },
      { href: '/conversations', label: 'Conversations', icon: MessagesSquare, permissions: ['conversations:read'] },
      { href: '/qualified-leads', label: 'Qualified leads', icon: Trophy, permissions: ['crm:read'] },
      { href: '/automation', label: 'Automation', icon: Workflow, permissions: ['automation:read'], phase: 5 },
      { href: '/analytics', label: 'Analytics', icon: BarChart3, permissions: ['analytics:read'], phase: 5 },
    ],
  },
  {
    title: 'Administration',
    items: [
      { href: '/users', label: 'Users', icon: Users, permissions: ['users:read'] },
      { href: '/roles', label: 'Roles & permissions', icon: KeyRound, permissions: ['roles:read'] },
      { href: '/groups', label: 'Groups', icon: UsersRound, permissions: ['groups:read'] },
      { href: '/industries', label: 'Industries', icon: Tags, permissions: ['leads:read'] },
      { href: '/cro', label: 'CRO agent', icon: Bot, permissions: ['cro:manage'] },
      { href: '/channels', label: 'Sending settings', icon: Send, permissions: ['campaigns:read'] },
      { href: '/suppression', label: 'Suppression list', icon: Ban, permissions: ['suppression:read'] },
      { href: '/simulator', label: 'WhatsApp simulator', icon: FlaskConical, permissions: ['channels:manage'] },
      { href: '/privacy', label: 'Data requests', icon: FileLock2, permissions: ['privacy:manage'] },
      { href: '/security/settings', label: 'Security settings', icon: Settings2, permissions: ['security:read'] },
      { href: '/security/sessions', label: 'All sessions', icon: MonitorSmartphone, permissions: ['security:read'] },
      { href: '/security/audit', label: 'Audit log', icon: History, permissions: ['audit:read'] },
    ],
  },
  {
    title: 'My account',
    items: [
      { href: '/account', label: 'Sign-in & 2FA', icon: ShieldCheck },
      { href: '/account/sessions', label: 'My sessions', icon: Laptop },
    ],
  },
];
