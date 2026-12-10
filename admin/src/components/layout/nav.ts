import {Activity, BarChart3, Bot, Building2, CreditCard, LayoutDashboard, LifeBuoy, MessageSquare, PlugZap, ScrollText, Settings, Users, UserSquare2, type LucideIcon} from 'lucide-react';
import {tickets} from '@/data/seed';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  keywords?: string;
}

export const NAV: {section: string; items: NavItem[]}[] = [
  {section: 'Overview', items: [{to: '/', label: 'Dashboard', icon: LayoutDashboard, keywords: 'home kpi overview'}]},
  {
    section: 'Customers',
    items: [
      {to: '/organizations', label: 'Organizations', icon: Building2, keywords: 'brokerage tenant account team'},
      {to: '/users', label: 'Users', icon: Users, keywords: 'agents members people'},
      {to: '/leads', label: 'Leads', icon: UserSquare2, keywords: 'pipeline contacts'},
    ],
  },
  {section: 'Revenue', items: [{to: '/billing', label: 'Billing', icon: CreditCard, keywords: 'mrr invoices subscriptions stripe payments'}]},
  {
    section: 'Platform',
    items: [
      {to: '/integrations', label: 'Integrations', icon: PlugZap, keywords: 'nango google sheets forms gmail hubspot sync'},
      {to: '/messaging', label: 'SMS & Calls', icon: MessageSquare, keywords: 'telnyx texts voice email ses'},
      {to: '/ai', label: 'AI usage', icon: Bot, keywords: 'assistant claude openai tokens cost'},
      {to: '/system', label: 'System status', icon: Activity, keywords: 'health uptime queue'},
    ],
  },
  {
    section: 'Operations',
    items: [
      {to: '/support', label: 'Support', icon: LifeBuoy, badge: tickets.filter((t) => t.status === 'open').length, keywords: 'tickets help inbox'},
      {to: '/audit', label: 'Audit log', icon: ScrollText, keywords: 'events security history'},
      {to: '/reports', label: 'Reports', icon: BarChart3, keywords: 'cohort retention funnel'},
      {to: '/settings', label: 'Settings', icon: Settings, keywords: 'flags plans admins api'},
    ],
  },
];

export const ALL_NAV = NAV.flatMap((s) => s.items);
