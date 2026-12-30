import {
  Activity,
  BarChart3,
  Bot,
  Building2,
  CreditCard,
  LayoutDashboard,
  Mail,
  LifeBuoy,
  MessageSquare,
  PhoneIncoming,
  PlugZap,
  Radar,
  ScrollText,
  Settings,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
  /** Not built yet: shows a "Soon" tag. */
  soon?: boolean;
  keywords?: string;
}

export const NAV: {section: string; items: NavItem[]}[] = [
  {
    section: 'Overview',
    items: [
      {to: '/', label: 'Dashboard', icon: LayoutDashboard, keywords: 'home kpi overview'},
      {to: '/activity', label: 'Site activity', icon: Radar, keywords: 'visitors traffic analytics homepage security attacks failed logins ip live'},
    ],
  },
  {
    section: 'Customers',
    items: [
      {to: '/organizations', label: 'Organizations', icon: Building2, keywords: 'brokerage tenant account team'},
      {to: '/demo-calls', label: 'Demo calls', icon: PhoneIncoming, keywords: 'homepage try call me now telnyx visitors balance'},
    ],
  },
  {section: 'Revenue', items: [{to: '/billing', label: 'Billing', icon: CreditCard, keywords: 'pricing plans credits packs price subscriptions stripe payments margin'}]},
  {
    section: 'Platform',
    items: [
      {to: '/integrations', label: 'Integrations', icon: PlugZap, keywords: 'nango google sheets forms gmail hubspot sync'},
      {to: '/messaging', label: 'SMS & Calls', icon: MessageSquare, keywords: 'telnyx texts voice email ses'},
      {to: '/ai', label: 'Virtual Assistant', icon: Bot, keywords: 'ai assistant ask realtyva claude openai model tokens cost price budget allowance limit'},
      {to: '/system', label: 'System status', icon: Activity, keywords: 'health uptime queue redis database worker jobs errors migrations'},
    ],
  },
  {
    section: 'Operations',
    items: [
      {to: '/support', label: 'Support', icon: LifeBuoy, keywords: 'tickets help inbox helpdesk customer requests enquiries contact website saved replies macros sla'},
      {to: '/email', label: 'Send Email', icon: Mail, keywords: 'ses compose mail message newsletter announcement send email customer'},
      {to: '/audit', label: 'Audit log', icon: ScrollText, keywords: 'events security history changes who did what trail export staff actions'},
      {to: '/reports', label: 'Reports', icon: BarChart3, keywords: 'cohort retention funnel growth monthly usage export csv calls texts activation'},
      {to: '/settings', label: 'Settings', icon: Settings, keywords: 'flags plans admins api'},
    ],
  },
];

export const ALL_NAV = NAV.flatMap((s) => s.items);
