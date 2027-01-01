import React from 'react';
import { LogOut, Mail } from 'lucide-react';
import type { User } from '../types/email';
import { Button } from '../components/Button';

export interface AppLayoutProps {
  user: User;
  onLogout: () => void;
  loggingOut?: boolean;
  children: React.ReactNode;
}

export const AppLayout: React.FC<AppLayoutProps> = ({ user, onLogout, loggingOut, children }) => {
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="sticky top-0 z-30 border-b border-gray-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-brand-500 text-white">
              <Mail className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <span className="text-base font-semibold tracking-tight text-gray-900">
                ReachInbox
              </span>
              <span className="ml-2 hidden text-xs text-gray-500 sm:inline">Email Scheduler</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2.5">
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  className="h-8 w-8 rounded-full border border-gray-200 object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-200 text-xs font-semibold text-gray-700">
                  {user.name.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="hidden text-right leading-tight sm:block">
                <p className="text-sm font-medium text-gray-900">{user.name}</p>
                <p className="text-xs text-gray-500">{user.email}</p>
              </div>
            </div>

            <Button
              variant="secondary"
              size="sm"
              onClick={onLogout}
              loading={loggingOut}
              aria-label="Log out"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
};
