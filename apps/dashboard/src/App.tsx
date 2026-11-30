import React, { Suspense, useMemo } from 'react';
import { ThemeProvider, CssBaseline } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getTheme } from './theme/theme.js';
import { useThemeStore } from './store/useThemeStore.js';
import { useLanguageStore } from './store/useLanguageStore.js';
import { BrowserRouter, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { RouteFallback } from './components/RouteFallback.js';
import { AppRoutes } from './routes/AppRoutes.js';
import { useClearCacheOnSignOut } from './hooks/useClearCacheOnSignOut.js';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

/**
 * The routes inside one page-level error boundary (REV-212): a render error anywhere, also in the full-window preview
 * outside the app shell, shows the fallback instead of a blank page, and navigating away clears it.
 */
export const RoutedApp: React.FC = () => {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary variant="page" resetKey={pathname}>
      {/* Pages outside the shell (the invitation, the full-window preview) wait for their chunk here (REV-248) */}
      <Suspense fallback={<RouteFallback />}>
        <AppRoutes />
      </Suspense>
    </ErrorBoundary>
  );
};

export const App: React.FC = () => {
  const { mode } = useThemeStore();
  const { language } = useLanguageStore();
  useClearCacheOnSignOut(queryClient);
  const currentTheme = useMemo(() => getTheme(mode, language), [mode, language]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={currentTheme}>
        <CssBaseline />
        <BrowserRouter>
          <RoutedApp />
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
};

export default App;
