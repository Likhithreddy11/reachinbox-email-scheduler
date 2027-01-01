import React from 'react';
import type { EmailStatus } from '../types/email';

const STATUS_META: Record<EmailStatus, { label: string; className: string }> = {
  SCHEDULED: {
    label: 'Scheduled',
    className: 'bg-blue-50 text-blue-700 border-blue-200',
  },
  PROCESSING: {
    label: 'Processing',
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  SENT: {
    label: 'Sent',
    className: 'bg-green-50 text-green-700 border-green-200',
  },
  FAILED: {
    label: 'Failed',
    className: 'bg-red-50 text-red-700 border-red-200',
  },
  RETRYING: {
    label: 'Retrying',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  RATE_LIMITED: {
    label: 'Rate limited',
    className: 'bg-orange-50 text-orange-700 border-orange-200',
  },
  DELIVERY_UNCERTAIN: {
    label: 'Delivery uncertain',
    className: 'bg-yellow-50 text-yellow-800 border-yellow-300',
  },
};

export interface StatusBadgeProps {
  status: EmailStatus;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status }) => {
  const meta = STATUS_META[status] ?? {
    label: status,
    className: 'bg-gray-50 text-gray-700 border-gray-200',
  };

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${meta.className}`}
    >
      {meta.label}
    </span>
  );
};
