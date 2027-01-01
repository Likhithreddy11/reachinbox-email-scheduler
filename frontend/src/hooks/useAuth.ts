import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';

export const AUTH_QUERY_KEY = ['auth', 'me'] as const;

export function useAuth() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: AUTH_QUERY_KEY,
    queryFn: api.getMe,
    retry: (failureCount, error) => {
      if (error instanceof ApiError && error.status === 401) return false;
      return failureCount < 1;
    },
    staleTime: 60_000,
  });

  const logout = async () => {
    await api.logout();
    queryClient.clear();
  };

  return {
    user: query.data?.user ?? null,
    isLoading: query.isLoading,
    isError: query.isError && !(query.error instanceof ApiError && query.error.status === 401),
    error: query.error,
    logout,
    refetch: query.refetch,
  };
}
