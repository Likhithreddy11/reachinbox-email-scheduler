import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { toLocalDateTimeInputValue } from '../lib/date';
import {
  ParsedRecipientsResult,
  parseRecipientsFile,
  parseRecipientsText,
} from '../lib/recipientsParser';
import { Button } from './Button';
import { FileUpload } from './FileUpload';
import { Input, Select, Textarea } from './Input';
import { Modal } from './Modal';
import { useToast } from './Toast';

export interface ComposeModalProps {
  open: boolean;
  onClose: () => void;
  onScheduled: () => void;
}

export const ComposeModal: React.FC<ComposeModalProps> = ({ open, onClose, onScheduled }) => {
  const { showToast } = useToast();

  const defaultStartTime = useMemo(
    () => toLocalDateTimeInputValue(new Date(Date.now() + 2 * 60 * 1000)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open],
  );

  const [senderId, setSenderId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [manualRecipients, setManualRecipients] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<ParsedRecipientsResult | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [startTime, setStartTime] = useState(defaultStartTime);
  const [delaySeconds, setDelaySeconds] = useState('2');
  const [hourlyLimit, setHourlyLimit] = useState('50');
  const [formError, setFormError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const sendersQuery = useQuery({
    queryKey: ['senders'],
    queryFn: api.getSenders,
    enabled: open,
  });

  useEffect(() => {
    if (open) {
      setStartTime(defaultStartTime);
      setFormError(null);
      setIdempotencyKey(crypto.randomUUID());
    }
  }, [open, defaultStartTime]);

  useEffect(() => {
    if (!senderId && sendersQuery.data && sendersQuery.data.length > 0) {
      setSenderId(sendersQuery.data[0]!.id);
    }
  }, [senderId, sendersQuery.data]);

  const effectiveParsed = useMemo(() => {
    if (parsedResult) return parsedResult;
    if (!manualRecipients.trim()) return null;
    try {
      return parseRecipientsText(manualRecipients, false);
    } catch {
      return null;
    }
  }, [parsedResult, manualRecipients]);

  const scheduleMutation = useMutation({
    mutationFn: async () => {
      if (!senderId) {
        throw new Error('Please select a sender account.');
      }
      if (!subject.trim()) {
        throw new Error('Subject is required.');
      }
      if (!body.trim()) {
        throw new Error('Email body is required.');
      }
      if (!effectiveParsed || effectiveParsed.valid.length === 0) {
        throw new Error('Add at least one valid recipient email or upload a CSV/TXT file.');
      }

      const startDate = new Date(startTime);
      if (Number.isNaN(startDate.getTime())) {
        throw new Error('Please choose a valid start date and time.');
      }

      const delayMs = Math.round(Number(delaySeconds) * 1000);
      if (!Number.isFinite(delayMs) || delayMs < 0) {
        throw new Error('Delay between emails must be 0 or greater.');
      }

      const limit = Number(hourlyLimit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('Hourly limit must be a positive integer.');
      }

      return api.scheduleCampaign(
        {
          senderId,
          subject: subject.trim(),
          body: body.trim(),
          recipients: effectiveParsed.valid,
          startTime: startDate.toISOString(),
          delayBetweenEmails: delayMs,
          hourlyLimit: limit,
        },
        idempotencyKey,
      );
    },
    onSuccess: (result) => {
      showToast(
        `Scheduled ${result.scheduledCount} email${result.scheduledCount === 1 ? '' : 's'} successfully.`,
        'success',
      );
      setSubject('');
      setBody('');
      setManualRecipients('');
      setUploadedFileName(null);
      setParsedResult(null);
      setFileError(null);
      setFormError(null);
      onScheduled();
      onClose();
    },
    onError: (err) => {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to schedule campaign.';
      setFormError(msg);
      showToast(msg, 'error');
    },
  });

  const handleFileSelected = async (file: File) => {
    setFileError(null);
    try {
      const result = await parseRecipientsFile(file);
      if (result.totalDetected === 0) {
        setFileError('No email addresses were found in this file.');
        return;
      }
      setUploadedFileName(file.name);
      setParsedResult(result);
    } catch (err) {
      setUploadedFileName(null);
      setParsedResult(null);
      setFileError(err instanceof Error ? err.message : 'Unable to parse file.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    scheduleMutation.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compose New Email Campaign"
      description="Schedule personalized delivery with BullMQ delayed jobs and distributed rate limiting."
      maxWidthClass="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {formError && (
          <div
            className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700"
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <Select
          id="compose-sender"
          label="From (Sender)"
          value={senderId}
          onChange={(e) => setSenderId(e.target.value)}
          disabled={sendersQuery.isLoading || scheduleMutation.isPending}
          hint={
            sendersQuery.data?.length === 0
              ? 'No active Ethereal senders configured yet. Run npm run ethereal:setup on the backend.'
              : undefined
          }
          required
        >
          {sendersQuery.isLoading && <option value="">Loading senders...</option>}
          {!sendersQuery.isLoading && sendersQuery.data?.length === 0 && (
            <option value="">No senders available</option>
          )}
          {sendersQuery.data?.map((sender) => (
            <option key={sender.id} value={sender.id}>
              {sender.name} &lt;{sender.email}&gt;
            </option>
          ))}
        </Select>

        <Input
          id="compose-subject"
          label="Subject"
          placeholder="Quick question about Q2 outbound"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={255}
          required
          disabled={scheduleMutation.isPending}
        />

        <Textarea
          id="compose-body"
          label="Body"
          rows={5}
          placeholder="Write your message..."
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          disabled={scheduleMutation.isPending}
        />

        <div className="space-y-2">
          <label className="block text-sm font-medium text-gray-700">Recipients (Leads)</label>
          <FileUpload
            fileName={uploadedFileName}
            error={fileError}
            disabled={scheduleMutation.isPending}
            onFileSelected={handleFileSelected}
            onClear={() => {
              setUploadedFileName(null);
              setParsedResult(null);
              setFileError(null);
            }}
          />

          {!uploadedFileName && (
            <Textarea
              id="compose-recipients"
              rows={2}
              placeholder="Or paste email addresses separated by commas or new lines (e.g. alice@example.com, bob@example.com)"
              value={manualRecipients}
              onChange={(e) => setManualRecipients(e.target.value)}
              disabled={scheduleMutation.isPending}
            />
          )}

          {effectiveParsed && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-green-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {effectiveParsed.valid.length} valid
              </span>
              <span className="text-amber-700">
                {effectiveParsed.duplicates.length} duplicate
                {effectiveParsed.duplicates.length === 1 ? '' : 's'} removed
              </span>
              <span className="text-red-700">
                {effectiveParsed.invalid.length} invalid row
                {effectiveParsed.invalid.length === 1 ? '' : 's'} skipped
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Input
            id="compose-start-time"
            type="datetime-local"
            label="Start time (local)"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            required
            disabled={scheduleMutation.isPending}
          />
          <Input
            id="compose-delay"
            type="number"
            min="0"
            step="1"
            label="Delay between emails (sec)"
            value={delaySeconds}
            onChange={(e) => setDelaySeconds(e.target.value)}
            hint="Server minimum applies"
            required
            disabled={scheduleMutation.isPending}
          />
          <Input
            id="compose-hourly-limit"
            type="number"
            min="1"
            step="1"
            label="Hourly limit"
            value={hourlyLimit}
            onChange={(e) => setHourlyLimit(e.target.value)}
            hint="Capped by server policy"
            required
            disabled={scheduleMutation.isPending}
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-gray-200 pt-4">
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={scheduleMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            loading={scheduleMutation.isPending}
            disabled={!senderId || !effectiveParsed || effectiveParsed.valid.length === 0}
          >
            Schedule Emails
          </Button>
        </div>
      </form>
    </Modal>
  );
};
