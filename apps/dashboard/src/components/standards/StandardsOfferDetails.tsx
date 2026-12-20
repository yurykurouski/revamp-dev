import React, { useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, Typography } from '@mui/material';
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import { useTranslation } from 'react-i18next';
import type { IStandardsOffer, StandardsCheck } from '@revamp/shared-types';
import { standardsNotMeasured } from '../../utils/offer.js';
import { scoreColor } from '../ScoreChip.js';

/** How long a copied snippet's button says so */
const COPIED_MS = 2000;

/**
 * The read-only part of the standards offer (REV-124, REV-302): the score before and after, and a copyable `<head>`
 * snippet or advice for each failed check. Shared by the lead review and the owner's request page; nothing here is
 * written by a model.
 */
export const StandardsOfferDetails: React.FC<{ standards: IStandardsOffer | undefined }> = ({
  standards,
}) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<StandardsCheck | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const failed = standards?.failed ?? [];
  const snippetOf = (check: StandardsCheck) =>
    standards?.fixes.find((fix) => fix.check === check)?.snippet;
  const notMeasured = standardsNotMeasured(standards);
  const { scoreBefore, scoreAfter } = standards ?? {};

  const copy = async (check: StandardsCheck, snippet: string) => {
    try {
      await navigator.clipboard.writeText(snippet);
    } catch {
      // Clipboard access refused: the snippet stays on screen to select by hand
      return;
    }
    setCopied(check);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), COPIED_MS);
  };

  return (
    <>
      {scoreBefore !== undefined && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {t('offer.view.scoreLabel')}
          </Typography>
          <Chip
            size="small"
            color={scoreColor(scoreAfter ?? scoreBefore)}
            label={
              scoreAfter !== undefined
                ? t('offer.view.scoreFlow', { before: scoreBefore, after: scoreAfter })
                : t('offer.view.scoreOnly', { before: scoreBefore })
            }
          />
          {scoreAfter !== undefined && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {t('offer.view.scoreNote')}
            </Typography>
          )}
        </Box>
      )}

      {notMeasured ? (
        <Typography variant="body2" data-testid="standards-offer-not-measured">
          {t('offer.view.notMeasured')}
        </Typography>
      ) : failed.length === 0 ? (
        <Typography variant="body2" data-testid="standards-offer-empty">
          {t('offer.view.none')}
        </Typography>
      ) : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1.5 }}>
          {failed.map((check) => {
            const snippet = snippetOf(check);
            const label = t(`seo.checks.${check}`);
            return (
              <Box
                component="li"
                key={check}
                data-testid={`standards-fix-${check}`}
                sx={{
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: 1,
                  p: 1.5,
                  minWidth: 0,
                }}
              >
                <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                  {label}
                </Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                  {t(`seo.hints.${check}`)}
                </Typography>
                {snippet ? (
                  <Box sx={{ mt: 1 }}>
                    <Box
                      sx={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 1,
                      }}
                    >
                      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                        {t('offer.view.snippetHint')}
                      </Typography>
                      <Button
                        size="small"
                        variant="outlined"
                        color="inherit"
                        aria-label={t('offer.view.copyLabel', { check: label })}
                        startIcon={
                          copied === check ? (
                            <CheckOutlined sx={{ fontSize: 16 }} />
                          ) : (
                            <ContentCopyOutlined sx={{ fontSize: 16 }} />
                          )
                        }
                        onClick={() => void copy(check, snippet)}
                      >
                        {copied === check ? t('offer.view.copied') : t('offer.view.copy')}
                      </Button>
                    </Box>
                    <Box
                      component="pre"
                      sx={{
                        mt: 0.75,
                        mb: 0,
                        p: 1,
                        borderRadius: 1,
                        bgcolor: 'surface.sunken',
                        fontFamily: 'monospace',
                        fontSize: '0.75rem',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        overflowX: 'auto',
                      }}
                    >
                      {snippet}
                    </Box>
                  </Box>
                ) : (
                  <Typography variant="body2" sx={{ mt: 1 }}>
                    <Box component="span" sx={{ fontWeight: 600 }}>
                      {t('offer.view.adviceLabel')}:{' '}
                    </Box>
                    {t(`offer.advice.${check}`)}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </>
  );
};
