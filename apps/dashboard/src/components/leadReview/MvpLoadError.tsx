import React from 'react';
import { Alert, Button, CircularProgress } from '@mui/material';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client.js';

/** The API's own message, or a plain "unreachable" for a network error: a raw `Failed to fetch` is never shown (REV-243) */
export const mvpLoadErrorMessage = (error: unknown, t: TFunction): string =>
  error instanceof ApiError ? error.message : t('mvpLoad.unreachable');

interface MvpLoadErrorProps {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  /** `blocking`: there is no page to show; `details`: the page shows from the lead, only its versions, flags and summary are missing */
  variant: 'blocking' | 'details';
}

/** A failed read of the lead's MVP, told apart from "no MVP yet" (404), with Retry (REV-243) */
export const MvpLoadError: React.FC<MvpLoadErrorProps> = ({ error, onRetry, retrying, variant }) => {
  const { t } = useTranslation();
  const message = mvpLoadErrorMessage(error, t);
  return (
    <Alert
      data-testid="mvp-load-error"
      role="alert"
      severity={variant === 'blocking' ? 'error' : 'warning'}
      sx={{ flexGrow: 1, minWidth: 0 }}
      action={
        <Button
          data-testid="mvp-load-retry"
          color="inherit"
          size="small"
          disabled={retrying}
          onClick={onRetry}
          startIcon={retrying ? <CircularProgress size={12} color="inherit" /> : undefined}
        >
          {t('mvpLoad.retry')}
        </Button>
      }
    >
      {t(variant === 'blocking' ? 'mvpLoad.failed' : 'mvpLoad.detailsFailed', { message })}
    </Alert>
  );
};
