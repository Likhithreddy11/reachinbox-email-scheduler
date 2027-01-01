import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Plus, RefreshCw, Search, Send } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import { AppLayout } from '../layouts/AppLayout';
import { Button } from '../components/Button';
import { ComposeModal } from '../components/ComposeModal';
import { EmailDetailModal } from '../components/EmailDetailModal';
import { EmailTable } from '../components/EmailTable';
import { useToast } from '../components/Toast';
import type { EmailSummary } from '../types/email';

type ActiveTab = 'scheduled' | 'sent';

export const DashboardPage: React.FC = () => {
  const { user, logout } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<ActiveTab>('scheduled');
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [composeOpen, setComposeOpen] = useState(false);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const statsQuery = useQuery({
    queryKey: ['dashboard-stats'],
    queryFn: api.getDashboardStats,
    refetchInterval: 10_000,
  });

  const emailsQuery = useQuery({
    queryKey: ['emails', activeTab, page, search],
    queryFn: () =>
      activeTab === 'scheduled'
        ? api.getScheduledEmails({ page, limit: 20, search })
        : api.getSentEmails({ page, limit: 20, search }),
    refetchInterval: 10_000,
  });

  if (!user) return null;

  const handleTabChange = (tab: ActiveTab) => {
    setActiveTab(tab);
    setPage(1);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearch(searchInput.trim());
    setPage(1);
  };

  const handleRefresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['emails'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      showToast('Signed out successfully.', 'info');
    } catch {
      showToast('Failed to log out. Please try again.', 'error');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleRowClick = (email: EmailSummary) => {
    setSelectedEmailId(email.id);
  };

  const stats = statsQuery.data;

  return (
    <AppLayout user={user} onLogout={handleLogout} loggingOut={loggingOut}>
      <div className="space-y-5">
        {/* Top action bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Email Campaigns</h1>
            <p className="text-sm text-gray-500">
              Monitor scheduled deliveries, rate-limit deferrals, and Ethereal send previews.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={handleRefresh} aria-label="Refresh emails">
              <RefreshCw className={`h-4 w-4 ${emailsQuery.isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button onClick={() => setComposeOpen(true)}>
              <Plus className="h-4 w-4" />
              Compose New Email
            </Button>
          </div>
        </div>

        {/* Navigation tabs + search */}
        <div className="flex flex-col gap-3 border-b border-gray-200 sm:flex-row sm:items-center sm:justify-between">
          <nav className="-mb-px flex gap-6" aria-label="Email views">
            <button
              type="button"
              onClick={() => handleTabChange('scheduled')}
              className={`inline-flex items-center gap-2 border-b-2 px-1 pb-3 text-sm font-medium transition-colors ${
                activeTab === 'scheduled'
                  ? 'border-brand-500 text-brand-600'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700'
              }`}
              aria-current={activeTab === 'scheduled' ? 'page' : undefined}
            >
              <Clock className="h-4 w-4" />
              Scheduled Emails
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                {stats?.totalScheduled ?? 0}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('sent')}
              className={`inline-flex items-center gap-2 border-b-2 px-1 pb-3 text-sm font-medium transition-colors ${
                activeTab === 'sent'
                  ? 'border-brand-500 text-brand-600'
                  : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700'
              }`}
              aria-current={activeTab === 'sent' ? 'page' : undefined}
            >
              <Send className="h-4 w-4" />
              Sent Emails
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                {(stats?.totalSent ?? 0) +
                  (stats?.totalFailed ?? 0) +
                  (stats?.totalUncertain ?? 0)}
              </span>
            </button>
          </nav>

          <form onSubmit={handleSearchSubmit} className="mb-2 flex items-center gap-2 sm:mb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="search"
                placeholder="Search recipient or subject"
                value={searchInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchInput(val);
                  if (val === '') {
                    setSearch('');
                    setPage(1);
                  }
                }}
                className="h-9 w-64 rounded-md border border-gray-300 bg-white pl-8 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
              />
            </div>
          </form>
        </div>

        {/* Table view */}
        <EmailTable
          mode={activeTab}
          items={emailsQuery.data?.items ?? []}
          pagination={emailsQuery.data?.pagination}
          isLoading={emailsQuery.isLoading}
          isError={emailsQuery.isError}
          errorMessage={emailsQuery.error instanceof Error ? emailsQuery.error.message : undefined}
          onRetry={() => void emailsQuery.refetch()}
          onPageChange={setPage}
          onRowClick={handleRowClick}
          onComposeClick={() => setComposeOpen(true)}
        />
      </div>

      <ComposeModal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onScheduled={() => {
          setActiveTab('scheduled');
          setPage(1);
          handleRefresh();
        }}
      />

      <EmailDetailModal
        emailId={selectedEmailId}
        onClose={() => setSelectedEmailId(null)}
      />
    </AppLayout>
  );
};
