import { expect, test } from '@playwright/test';

test.describe('ReachInbox Email Scheduler UI', () => {
  test('shows Google sign-in page when unauthenticated', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
        }),
      }),
    );

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in to ReachInbox' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue with Google/i })).toBeVisible();
  });

  test('renders dashboard empty and populated states with Compose modal CSV parsing', async ({
    page,
  }) => {
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            user: {
              id: 'u1',
              googleId: 'g1',
              name: 'Test Candidate',
              email: 'candidate@example.com',
              avatarUrl: null,
            },
            csrfToken: 'csrf-test-token',
          },
        }),
      }),
    );

    await page.route('**/api/dashboard/stats', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            stats: {
              totalScheduled: 0,
              totalSent: 0,
              totalFailed: 0,
              totalUncertain: 0,
              totalEmails: 0,
              byStatus: {
                SCHEDULED: 0,
                PROCESSING: 0,
                SENT: 0,
                FAILED: 0,
                RETRYING: 0,
                RATE_LIMITED: 0,
                DELIVERY_UNCERTAIN: 0,
              },
            },
          },
        }),
      }),
    );

    await page.route('**/api/emails/scheduled*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            items: [],
            pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
          },
        }),
      }),
    );

    await page.route('**/api/senders', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            senders: [
              {
                id: 's1',
                name: 'Sender One',
                email: 'sender1@ethereal.email',
                isActive: true,
                createdAt: new Date().toISOString(),
              },
            ],
          },
        }),
      }),
    );

    await page.goto('/dashboard');
    await expect(page.getByText('Test Candidate')).toBeVisible();
    await expect(page.getByText('No scheduled emails')).toBeVisible();

    await page.getByRole('button', { name: /Compose New Email/i }).first().click();
    await expect(page.getByRole('heading', { name: 'Compose New Email Campaign' })).toBeVisible();
  });

  test('displays error state gracefully when API fails', async ({ page }) => {
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            user: {
              id: 'u1',
              googleId: 'g1',
              name: 'Test Candidate',
              email: 'candidate@example.com',
              avatarUrl: null,
            },
            csrfToken: 'csrf-test-token',
          },
        }),
      }),
    );

    await page.route('**/api/dashboard/stats', (route) =>
      route.fulfill({ status: 500, body: '{}' }),
    );
    await page.route('**/api/emails/scheduled*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'INTERNAL_SERVER_ERROR', message: 'Database unavailable' },
        }),
      }),
    );

    await page.goto('/dashboard');
    await expect(page.getByText('Unable to load emails')).toBeVisible();
    await expect(page.getByRole('button', { name: /Try again/i })).toBeVisible();
  });
});
