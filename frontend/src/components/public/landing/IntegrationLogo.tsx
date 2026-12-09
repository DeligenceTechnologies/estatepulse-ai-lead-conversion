import React from 'react';
import type { Integration } from './integrations';

/** A provider's mark, or its icon when it has none (the generic webhook). */
export const IntegrationLogo: React.FC<{ item: Integration; className?: string }> = ({ item, className = '' }) =>
  item.logo ? (
    <img className={className} src={item.logo} alt="" width={28} height={28} loading="lazy" decoding="async" />
  ) : item.Icon ? (
    <item.Icon className={className} />
  ) : null;
