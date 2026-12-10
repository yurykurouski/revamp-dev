import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Stack, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { loadTurnstile, type TurnstileApi } from '../../utils/turnstile.js';

interface TurnstileWidgetProps {
  siteKey: string;
  /** Changing it resets the widget: a token works once, so the form bumps it after every answer that used one */
  resetKey: number;
  onToken: (token: string | null) => void;
}

type WidgetState = 'loading' | 'ready' | 'loadFailed' | 'error';

/** Cloudflare Turnstile in the public check form (REV-259); the token is null until the visitor passes, and again when it expires */
export const TurnstileWidget: React.FC<TurnstileWidgetProps> = ({ siteKey, resetKey, onToken }) => {
  const { t } = useTranslation();
  const mode = useTheme().palette.mode;
  const host = useRef<HTMLDivElement | null>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [state, setState] = useState<WidgetState>('loading');
  const [attempt, setAttempt] = useState(0);
  const lastReset = useRef(resetKey);

  useEffect(() => {
    let current = true;
    setState('loading');
    loadTurnstile().then(
      (api) => {
        if (!current || !host.current) return;
        const id = api.render(host.current, {
          sitekey: siteKey,
          theme: mode,
          language: 'auto',
          action: 'public-check',
          callback: (token: string) => {
            setState('ready');
            onTokenRef.current(token);
          },
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => {
            setState('error');
            onTokenRef.current(null);
          },
        });
        widget.current = { api, id };
        setState('ready');
      },
      () => current && setState('loadFailed'),
    );
    return () => {
      current = false;
      const rendered = widget.current;
      widget.current = null;
      if (rendered) rendered.api.remove(rendered.id);
    };
  }, [siteKey, mode, attempt]);

  useEffect(() => {
    if (lastReset.current === resetKey) return;
    lastReset.current = resetKey;
    onTokenRef.current(null);
    const rendered = widget.current;
    if (rendered) {
      setState('ready');
      rendered.api.reset(rendered.id);
    }
  }, [resetKey]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return (
    <Stack spacing={1}>
      <Box ref={host} sx={{ minHeight: state === 'loadFailed' ? 0 : 65 }} />
      {state === 'error' && <Alert severity="error">{t('ownerCheck.captcha.failed')}</Alert>}
      {state === 'loadFailed' && (
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" onClick={retry}>
              {t('ownerCheck.captcha.retry')}
            </Button>
          }
        >
          {t('ownerCheck.captcha.loadFailed')}
        </Alert>
      )}
    </Stack>
  );
};
