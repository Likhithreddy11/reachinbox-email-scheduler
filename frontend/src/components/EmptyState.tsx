import React from 'react';
import { LucideIcon } from 'lucide-react';

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({ icon: Icon, title, description, action }) => (
  <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
    <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100 text-gray-500">
      <Icon className="h-6 w-6" />
    </div>
    <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
    <p className="mt-1 max-w-sm text-sm text-gray-500">{description}</p>
    {action && <div className="mt-5">{action}</div>}
  </div>
);
