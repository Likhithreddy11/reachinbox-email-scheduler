import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, Mail } from 'lucide-react';
import { getGoogleLoginUrl } from '../lib/api';
import { Button } from '../components/Button';

const ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: 'Google sign-in was cancelled. Please try again.',
  oauth_state_missing: 'Your sign-in session expired. Please try again.',
  oauth_state_mismatch: 'Security verification failed during sign-in. Please retry.',
  oauth_token_exchange_failed: 'Could not verify your Google account. Check OAuth credentials.',
  oauth_email_unverified: 'Please use a verified Google account email address.',
  oauth_failed: 'Sign-in failed. Please try again.',
};

export const LoginPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const [redirecting, setRedirecting] = useState(false);

  const errorCode = searchParams.get('error');
  const errorMessage = errorCode
    ? (ERROR_MESSAGES[errorCode] ?? 'Authentication failed. Please try again.')
    : null;

  const handleGoogleSignIn = () => {
    setRedirecting(true);
    window.location.href = getGoogleLoginUrl();
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-gray-50 px-4 py-12">
      <div className="w-full max-w-md rounded-lg border border-gray-200 bg-white p-8 shadow-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg bg-brand-500 text-white">
            <Mail className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-gray-900">
            Sign in to ReachInbox
          </h1>
          <p className="mt-1.5 text-sm text-gray-500">
            Schedule and track outbound email campaigns backed by BullMQ and PostgreSQL.
          </p>
        </div>

        {errorMessage && (
          <div
            className="mb-5 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700"
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <Button
          variant="secondary"
          size="lg"
          loading={redirecting}
          onClick={handleGoogleSignIn}
          className="w-full"
        >
          {!redirecting && (
            <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
          )}
          Continue with Google
        </Button>

        <p className="mt-6 text-center text-xs text-gray-400">
          Uses server-side Google OAuth 2.0 with PKCE and HTTP-only session cookies.
        </p>
      </div>
    </div>
  );
};
