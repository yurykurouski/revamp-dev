import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Snackbar,
  Typography,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined';
import CheckOutlined from '@mui/icons-material/CheckOutlined';
import { useTranslation } from 'react-i18next';
import type { StandardsCheck } from '@revamp/shared-types';
import type { ILeadItem } from '../../api/client.js';
import {
  canRegenerateMvp,
  useGenerateMvpMutation,
  useIsMvpGenerationPending,
} from '../../hooks/useLeads.js';
import { usePermissions } from '../../hooks/usePermissions.js';
import { offerReasonsText, standardsNotMeasured } from '../../utils/offer.js';
import { MvpGenerationDialog, type MvpGenerationChoice } from '../MvpGenerationDialog.js';
import { scoreColor } from '../ScoreChip.js';
import { MvpGenerationFailure, hasGenerationFailure } from './MvpGenerationFailure.js';

/** How long a copied snippet's button says so */
const COPIED_MS = 2000;

/**
 * The Prototype step of a lead whose site is too complex to redesign (REV-124): the web-standards checks it fails,
 * a `<head>` fix for each that code could build from the audit (or advice when it could not), the score before and
 * after, and "Generate redesign anyway". Nothing here is written by a model.
 */
export const StandardsOfferView: React.FC<{ lead: ILeadItem }> = ({ lead }) => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const generate = useGenerateMvpMutation();
  const isPending = useIsMvpGenerationPending(lead.id);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<StandardsCheck | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const offer = lead.offer;
  const standards = offer?.standards;
  const failed = standards?.failed ?? [];
  const snippetOf = (check: StandardsCheck) =>
    standards?.fixes.find((fix) => fix.check === check)?.snippet;
  const busy = lead.status === 'GENERATING' || isPending;
  const notMeasured = standardsNotMeasured(standards);
  // Generation is possible only in the statuses the API allows (REV-31); a running one shows the chip instead
  const canGenerate = canWrite && canRegenerateMvp(lead.status);

  const confirmRedesign = (choice: MvpGenerationChoice) => {
    setConfirmOpen(false);
    generate.mutate(
      {
        auditId: lead.auditId || lead.id,
        leadId: lead.id,
        forceRegenerate: true,
        forceRedesign: true,
        ...choice,
      },
      { onError: (err) => setError(err instanceof Error ? err.message : String(err)) },
    );
  };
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
    <Card
      data-testid="standards-offer"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        p: 2,
        overflowX: 'hidden',
        overflowY: 'auto',
        height: { xs: 720, lg: '100%' },
      }}
    >
      {hasGenerationFailure(lead) && !isPending && <MvpGenerationFailure lead={lead} />}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
          {t('offer.view.title')}
        </Typography>
        {busy && (
          <Chip
            icon={<CircularProgress size={12} />}
            label={t('kanban.generating')}
            size="small"
            color="warning"
            variant="outlined"
          />
        )}
      </Box>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('offer.view.intro')}
      </Typography>
      {offer?.reasons.length ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('offer.view.reasonLine', { reasons: offerReasonsText(t, offer.reasons) })}
        </Typography>
      ) : null}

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

      {/* A viewer reads the offer but cannot start a generation (REV-207) */}
      {canGenerate && (
        <Box sx={{ mt: 'auto', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Button
            variant="outlined"
            sx={{ alignSelf: 'flex-start', fontWeight: 600 }}
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            {t('offer.view.redesign')}
          </Button>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {t('offer.view.redesignHint')}
          </Typography>
        </Box>
      )}

      <MvpGenerationDialog
        open={confirmOpen}
        title={t('offer.view.confirmTitle')}
        body={t('offer.view.confirmBody', { name: lead.businessName })}
        confirmLabel={t('offer.view.confirm')}
        confirmIcon={<RefreshIcon />}
        onClose={() => setConfirmOpen(false)}
        onConfirm={confirmRedesign}
      />
      <Snackbar
        open={Boolean(error)}
        autoHideDuration={6000}
        onClose={() => setError(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="error" onClose={() => setError(null)}>
          {t('regenerate.failed', { message: error ?? '' })}
        </Alert>
      </Snackbar>
    </Card>
  );
};
