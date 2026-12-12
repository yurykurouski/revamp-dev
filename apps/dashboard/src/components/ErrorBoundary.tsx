import React from 'react';
import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { logClientError } from '../utils/logger.js';
import { ROUTES } from '../routes/paths.js';

export type ErrorBoundaryVariant = 'page' | 'section';

interface ErrorBoundaryProps {
  children?: React.ReactNode;
  /** The error clears when this changes (the route's path), so navigating away recovers */
  resetKey?: string;
  /** `page` fills the window (the whole app, the full-window preview); `section` sits inside the app shell */
  variant: ErrorBoundaryVariant;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Fallback of a render error (REV-212). It depends on nothing that could be what failed: no React Query, no stores,
 * no router context; only i18n and MUI, and plain links.
 */
export const ErrorFallback: React.FC<{ variant: ErrorBoundaryVariant }> = ({ variant }) => {
  const { t } = useTranslation();
  return (
    <Box
      data-testid="error-fallback"
      data-variant={variant}
      sx={
        variant === 'page'
          ? {
              minHeight: '100vh',
              p: 3,
              bgcolor: 'background.default',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }
          : { py: 2 }
      }
    >
      <Alert
        severity="error"
        sx={{ maxWidth: 640, width: '100%' }}
        action={
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', whiteSpace: 'nowrap' }}>
            <Button color="inherit" size="small" onClick={() => window.location.reload()}>
              {t('errorBoundary.reload')}
            </Button>
            <Button color="inherit" size="small" component="a" href={ROUTES.queue}>
              {t('errorBoundary.backToQueue')}
            </Button>
          </Box>
        }
      >
        <AlertTitle>{t('errorBoundary.title')}</AlertTitle>
        {t('errorBoundary.body')}
      </Alert>
    </Box>
  );
};

/** Catches a render error below it, logs it and shows `ErrorFallback` instead of a blank page (REV-212) */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const component = info.componentStack
      ?.split('\n')
      .find((line) => line.trim())
      ?.trim();
    logClientError('render', error.message, { route: window.location.pathname, component }, error);
  }

  componentDidUpdate(prev: ErrorBoundaryProps): void {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey)
      this.setState({ hasError: false });
  }

  render(): React.ReactNode {
    if (this.state.hasError) return <ErrorFallback variant={this.props.variant} />;
    return this.props.children;
  }
}
