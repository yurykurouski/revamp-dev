import React, { useEffect, useState } from 'react';
import { Box, CircularProgress } from '@mui/material';
import { useTranslation } from 'react-i18next';

/** A page chunk that loads faster than this shows no spinner at all, so a quick navigation does not flash */
export const ROUTE_FALLBACK_DELAY_MS = 200;

/** What the shell shows while a lazy page's chunk loads (REV-248): a centered progress ring, after a short delay */
export const RouteFallback: React.FC = () => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), ROUTE_FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!visible) return null;
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
      <CircularProgress aria-label={t('routeFallback.loading')} color="primary" />
    </Box>
  );
};
