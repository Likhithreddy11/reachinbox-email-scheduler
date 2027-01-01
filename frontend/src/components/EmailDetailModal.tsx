import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink } from 'lucide-react';
import { api } from '../lib/api';
import { formatLocalDateTime } from '../lib/date';
import { Modal } from './Modal';
import { StatusBadge } from './StatusBadge';

export interface EmailDetailModalProps {
  emailId: string | null;
  onClose: () => void;
}

export const EmailDetailModal: React.FC<EmailDetailModalProps> = ({ emailId, onClose }) => {
  const query = useQuery({
    queryKey: ['email', emailId],
    queryFn: () => api.getEmailById(emailId!),
    enabled: Boolean(emailId),
  });

  const email = query.data;

  return (
    <Modal
      open={Boolean(emailId)}
      onClose={onClose}
      title="Email Delivery Details"
      description={email ? email.recipient : undefined}
      maxWidthClass="max-w-xl"
    >
      {query.isLoading && (
        <div className="space-y-3 py-6">
          <div className="h-4 w-2/3 animate-pulse rounded bg-gray-200" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-gray-200" />
          <div className="h-24 w-full animate-pulse rounded bg-gray-100" />
        </div>
      )}

      {query.isError && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Failed to load email details.
        </div>
      )}

      {email && (
        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between">
            <StatusBadge status={email.status} />
            {email.previewUrl && (
              <a
                href={email.previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-brand-600 hover:underline"
              >
                Open Ethereal Preview
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>

          {email.status === 'DELIVERY_UNCERTAIN' && (
            <div className="flex items-start gap-2 rounded-md border border-yellow-300 bg-yellow-50 px-3 py-2.5 text-xs text-yellow-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-700" />
              <div>
                <strong>Manual reconciliation required.</strong> The SMTP connection ended ambiguously
                after send started. Automatic retry is halted to avoid duplicate delivery.
              </div>
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-md border border-gray-200 bg-gray-50 p-4 text-xs">
            <div>
              <dt className="font-medium text-gray-500">Sender</dt>
              <dd className="mt-0.5 text-gray-900">
                {email.sender.name} ({email.sender.email})
              </dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Attempts</dt>
              <dd className="mt-0.5 text-gray-900">
                {email.attempts} / {email.maxAttempts}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Original scheduled time</dt>
              <dd className="mt-0.5 text-gray-900">
                {formatLocalDateTime(email.originalScheduledAt)}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Current scheduled time</dt>
              <dd className="mt-0.5 text-gray-900">{formatLocalDateTime(email.scheduledAt)}</dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">Sent time</dt>
              <dd className="mt-0.5 text-gray-900">{formatLocalDateTime(email.sentAt)}</dd>
            </div>
            <div>
              <dt className="font-medium text-gray-500">SMTP Message-ID</dt>
              <dd className="mt-0.5 truncate font-mono text-[11px] text-gray-800" title={email.messageId ?? ''}>
                {email.messageId ?? '—'}
              </dd>
            </div>
          </dl>

          {email.errorMessage && (
            <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <strong className="font-medium">Last status note:</strong> {email.errorMessage}
            </div>
          )}

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Subject</h3>
            <p className="mt-1 font-medium text-gray-900">{email.subject}</p>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Body</h3>
            <pre className="mt-1 whitespace-pre-wrap rounded-md border border-gray-200 bg-white p-3 font-sans text-sm text-gray-700">
              {email.body}
            </pre>
          </div>
        </div>
      )}
    </Modal>
  );
};
