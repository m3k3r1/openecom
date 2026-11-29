import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiProblem } from './lib/api';
import { createAppRouter } from './router';

/** The client that holds what the app has read. A request the server turned down is not tried again. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10 * 1000,
        retry: (failures, error) => {
          if (error instanceof ApiProblem && error.status >= 400 && error.status < 500) return false;
          return failures < 2;
        },
      },
    },
  });
}

/** The whole web app: the pages, and what they read from the server. */
export function App() {
  const [queryClient] = useState(createQueryClient);
  const [router] = useState(createAppRouter);
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
