import React, { useEffect, useRef } from 'react';
import { Box, Card, Select, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { RevampLogo } from '../RevampLogo.js';
import { PrivacyLink } from '../legal/PrivacyLink.js';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES, type AppLanguage } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { switchLanguage } from '../../i18n/index.js';

interface PublicPageShellProps {
  /** The page's one `h1` */
  title: string;
  subtitle?: string;
  /** A wider card, for the request page with its prototype frame */
  wide?: boolean;
  /** Changing it moves focus to the heading, so a screen reader hears the new state; going from undefined to a value does not (REV-259) */
  focusKey?: string;
  /** The privacy page itself leaves the footer link out (REV-176) */
  hidePrivacyLink?: boolean;
  children?: React.ReactNode;
}

/**
 * The frame of every public owner page (REV-259): a card on the page background with the logo and a language select,
 * since there is no top bar. No rail and no link to a studio page: the owner has no account.
 */
export const PublicPageShell: React.FC<PublicPageShellProps> = ({
  title,
  subtitle,
  wide,
  focusKey,
  hidePrivacyLink,
  children,
}) => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const lastFocusKey = useRef(focusKey);

  useEffect(() => {
    const previous = lastFocusKey.current;
    if (previous === focusKey) return;
    lastFocusKey.current = focusKey;
    // The first value (undefined while loading) is the page arriving, not a change of screen
    if (previous !== undefined) heading.current?.focus();
  }, [focusKey]);

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'start center',
        p: 2,
        backgroundColor: 'background.default',
      }}
    >
      <Card
        component="main"
        sx={{ width: '100%', maxWidth: wide ? 960 : 480, p: 3.5, mt: { xs: 0, sm: 4 } }}
      >
        <Stack spacing={2}>
          <Box
            sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}
          >
            <RevampLogo />
            <Select
              native
              size="small"
              value={language}
              onChange={(event) => void switchLanguage(event.target.value as AppLanguage)}
              inputProps={{ 'aria-label': t('language.label') }}
              sx={{ minWidth: 130 }}
            >
              {SUPPORTED_LANGUAGES.map((code) => (
                <option key={code} value={code} lang={code}>
                  {LANGUAGE_NAMES[code]}
                </option>
              ))}
            </Select>
          </Box>
          <Box>
            <Typography
              ref={heading}
              tabIndex={-1}
              variant="h5"
              component="h1"
              sx={{ outline: 'none' }}
            >
              {title}
            </Typography>
            {subtitle && (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {subtitle}
              </Typography>
            )}
          </Box>
          {children}
          {!hidePrivacyLink && (
            <Typography variant="body2" component="footer" sx={{ color: 'text.secondary' }}>
              <PrivacyLink />
            </Typography>
          )}
        </Stack>
      </Card>
    </Box>
  );
};
