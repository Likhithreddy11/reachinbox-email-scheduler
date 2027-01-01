import React from 'react';
import { AlertTriangle, ExternalLink, Mail, RefreshCw } from 'lucide-react';
import type { EmailSummary, Pagination as PaginationMeta } from '../types/email';
import { formatLocalDateTime } from '../lib/date';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { Pagination } from './Pagination';
import { TableSkeleton } from './Skeleton';
import { StatusBadge } from './StatusBadge';

export interface EmailTableProps {
  mode: 'scheduled' | 'sent';
  items: EmailSummary[];
  pagination?: PaginationMeta;
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  onRowClick: (email: EmailSummary) => void;
  onComposeClick?: () => void;
}

export const EmailTable: React.FC<EmailTableProps> = ({
  mode,
  items,
  pagination,
  isLoading,
  isError,
  errorMessage,
  onRetry,
  onPageChange,
  onRowClick,
  onComposeClick,
}) => {
  if (isLoading) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white">
        <TableSkeleton rows={6} cols={mode === 'sent' ? 5 : 4} />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-lg border border-red-200 bg-white px-6 py-12 text-center">
        <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-red-500" />
        <h3 className="text-sm font-semibold text-gray-900">Unable to load emails</h3>
        <p className="mt-1 text-sm text-gray-500">
          {errorMessage ?? 'Something went wrong while fetching email records.'}
        </p>
        <div className="mt-4">
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            Try again
          </Button>
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white">
        <EmptyState
          icon={Mail}
          title={mode === 'scheduled' ? 'No scheduled emails' : 'No sent emails yet'}
          description={
            mode === 'scheduled'
              ? 'Schedule a campaign to see upcoming, processing, or rate-limited deliveries here.'
              : 'Completed, failed, and delivery-uncertain email attempts will appear here.'
          }
          action={
            mode === 'scheduled' && onComposeClick ? (
              <Button onClick={onComposeClick}>Compose New Email</Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
          <thead className="bg-gray-50">
            <tr>
              <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
                Recipient
              </th>
              <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
                Subject
              </th>
              <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
                {mode === 'scheduled' ? 'Scheduled Time' : 'Sent Time'}
              </th>
              <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
                Status
              </th>
              {mode === 'sent' && (
                <th scope="col" className="px-5 py-3 text-xs font-semibold uppercase tracking-wide text-gray-500">
                  Preview
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 bg-white">
            {items.map((email) => {
              const timestamp =
                mode === 'scheduled' ? email.scheduledAt : (email.sentAt ?? email.updatedAt);

              return (
                <tr
                  key={email.id}
                  onClick={() => onRowClick(email)}
                  className="cursor-pointer transition-colors hover:bg-gray-50"
                >
                  <td className="whitespace-nowrap px-5 py-3.5 font-medium text-gray-900">
                    <div>{email.recipient}</div>
                    <div className="text-xs font-normal text-gray-500">via {email.sender.email}</div>
                  </td>
                  <td className="max-w-xs truncate px-5 py-3.5 text-gray-700" title={email.subject}>
                    {email.subject}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5 text-gray-600">
                    {formatLocalDateTime(timestamp)}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3.5">
                    <StatusBadge status={email.status} />
                  </td>
                  {mode === 'sent' && (
                    <td
                      className="whitespace-nowrap px-5 py-3.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {email.previewUrl ? (
                        <a
                          href={email.previewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-700 hover:underline"
                        >
                          View in Ethereal
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : email.status === 'DELIVERY_UNCERTAIN' ? (
                        <span className="text-xs font-medium text-yellow-700">Check manually</span>
                      ) : (
                        <span className="text-xs text-gray-400">—</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pagination && (
        <Pagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          total={pagination.total}
          limit={pagination.limit}
          onPageChange={onPageChange}
        />
      )}
    </div>
  );
};
