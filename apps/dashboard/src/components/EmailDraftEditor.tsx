import React from 'react';
import { Box, Typography, TextField, Button, Chip, Card, CardContent } from '@mui/material';
import { alpha } from '@mui/material/styles';
import MailOutlineIcon from '@mui/icons-material/MailOutlined';
import VisibilityIcon from '@mui/icons-material/Visibility';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import type { ISenderView } from '@revamp/shared-types';
import type { ILeadItem, IMvpProjectDetail } from '../api/client.js';
import { mvpPreviewVersion, withPreviewVersion } from '../hooks/useLeads.js';
import { useTranslation } from 'react-i18next';
import type { Translation } from '../i18n/locales/en.js';
import type { EmailDraft } from '../hooks/useEmailDraft.js';
import type { DraftSaveStatus } from '../hooks/useDraftAutosave.js';
import { RADIUS, TOKENS } from '../theme/theme.js';
import { recipientOf } from '../utils/emailRecipient.js';

/** The recipient preview mimics a light inbox in both dashboard modes, colored by the light tokens */
const INBOX = TOKENS.light;

interface EmailDraftEditorProps {
  lead: ILeadItem;
  /** The draft, owned by the lead review so it survives moving between steps (REV-77) */
  draft: EmailDraft;
  /** The lead's MVP: a later change re-publishes the banner at the same URL (REV-127) */
  mvp?: IMvpProjectDetail | null;
  /** The studio's sender, shown as the From of the preview (REV-221); never a platform address */
  sender?: ISenderView;
  /** Whether the draft is being saved on the lead (REV-196); nothing is shown while idle */
  saveStatus?: DraftSaveStatus;
}

const TEMPLATE_VARIABLES: Array<keyof Translation['email']['variables']> = [
  'businessName',
  'city',
  'demoUrl',
  'score',
  'lcpSeconds',
  'criticalFlaws',
];

/** The outreach email editor with a live inbox preview; approving and rejecting live in the review's action bar */
export const EmailDraftEditor: React.FC<EmailDraftEditorProps> = ({
  lead,
  draft,
  mvp,
  sender,
  saveStatus = 'idle',
}) => {
  const { t } = useTranslation();
  const { subject, preheader, body, setSubject, setPreheader, setBody, insertTag, renderText } =
    draft;
  const demoUrl = lead.previewUrl;
  const recipient = recipientOf(lead);
  // Versioned like the preview, so a re-publish never shows a cached banner (REV-127)
  const bannerUrl = withPreviewVersion(lead.comparisonBannerUrl, mvpPreviewVersion(lead, mvp));

  return (
    // Split layout: editor on the left, recipient preview on the right
    <Box
      sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: '1fr 1fr' }, gap: 3 }}
    >
      {/* LEFT: Email Draft Inputs */}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1 }}
        >
          <MailOutlineIcon color="primary" />
          {t('email.editorTitle')}
        </Typography>
        {saveStatus !== 'idle' && (
          <Typography
            variant="caption"
            role="status"
            data-testid="draft-save-status"
            sx={{ color: saveStatus === 'error' ? 'error.main' : 'text.secondary' }}
          >
            {t(`email.draftStatus.${saveStatus}`)}
          </Typography>
        )}

        <TextField
          label={t('email.subject')}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          fullWidth
          size="small"
          required
          helperText={t('email.subjectHelper')}
        />

        <TextField
          label={t('email.preheader')}
          value={preheader}
          onChange={(e) => setPreheader(e.target.value)}
          fullWidth
          size="small"
          helperText={t('email.preheaderHelper')}
        />

        {/* Template variable pills */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>
            {t('email.insertVariable')}
          </Typography>
          {TEMPLATE_VARIABLES.map((variable) => (
            <Chip
              key={variable}
              label={t(`email.variables.${variable}`)}
              size="small"
              onClick={() => insertTag(`{{${variable}}}`)}
              clickable
              sx={{
                fontSize: '0.75rem',
                fontFamily: 'monospace',
                backgroundColor: 'action.hover',
              }}
            />
          ))}
        </Box>

        <TextField
          label={t('email.body')}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          multiline
          rows={12}
          fullWidth
          sx={{
            '& .MuiInputBase-root': {
              fontFamily: 'inherit',
              fontSize: '0.9rem',
              lineHeight: 1.6,
            },
          }}
        />
      </Box>

      {/* RIGHT: Live preview of the email as the recipient sees it */}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1 }}
        >
          <VisibilityIcon color="action" />
          {t('email.previewTitle')}
        </Typography>

        {/* Email client shell */}
        <Card
          sx={{
            overflow: 'hidden',
            backgroundColor: INBOX.background.paper,
            color: INBOX.text.primary,
          }}
        >
          {/* Mail client header bar */}
          <Box
            sx={{
              p: 2,
              backgroundColor: INBOX.surface.raised,
              borderBottom: `1px solid ${INBOX.border.subtle}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            <Typography variant="subtitle2" sx={{ fontWeight: 700, color: INBOX.text.primary }}>
              {renderText(subject)}
            </Typography>

            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box
                  sx={{
                    width: 28,
                    height: 28,
                    borderRadius: '50%',
                    backgroundColor: INBOX.tones.primary,
                    color: INBOX.onTone.primary,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                  }}
                >
                  R
                </Box>
                <Box>
                  <Typography
                    variant="caption"
                    sx={{ fontWeight: 700, color: INBOX.text.primary, display: 'block' }}
                  >
                    {sender?.configured
                      ? `${sender.name} <${sender.address}>`
                      : t('settings.sender.none')}
                  </Typography>
                  <Typography
                    variant="caption"
                    component="span"
                    sx={{
                      color: recipient ? INBOX.text.secondary : INBOX.tones.warning,
                      display: 'block',
                    }}
                  >
                    {recipient
                      ? `${t('email.to')} ${recipient.name} <${recipient.address}>`
                      : `${t('email.to')} ${t('email.noRecipient')}`}
                  </Typography>
                  {recipient && lead.emailGuessed && (
                    <Typography
                      variant="caption"
                      component="span"
                      sx={{ color: INBOX.text.secondary, display: 'block', fontStyle: 'italic' }}
                    >
                      {t('email.guessedRecipient')}
                    </Typography>
                  )}
                </Box>
              </Box>

              <Typography variant="caption" sx={{ color: INBOX.text.secondary }}>
                {t('email.justNow')}
              </Typography>
            </Box>
          </Box>

          {/* Email message body */}
          <CardContent sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2.5 }}>
            <Typography
              variant="body2"
              sx={{
                whiteSpace: 'pre-wrap',
                lineHeight: 1.7,
                color: INBOX.text.primary,
                fontSize: '0.925rem',
              }}
            >
              {renderText(body)}
            </Typography>

            {/* Embedded Comparison Banner Collage Preview */}
            {bannerUrl && (
              <Box sx={{ my: 1 }}>
                <Typography
                  variant="caption"
                  sx={{ color: INBOX.text.secondary, fontWeight: 600, mb: 0.5, display: 'block' }}
                >
                  {t('email.attachment')}
                </Typography>
                {/* The whole banner as it is attached, measured values included; opens full size (REV-127) */}
                <Box
                  component="a"
                  href={bannerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('email.openBanner')}
                  title={t('email.openBanner')}
                  sx={{
                    display: 'block',
                    borderRadius: `${RADIUS.md}px`,
                    '&:focus-visible': {
                      outline: `2px solid ${INBOX.tones.primary}`,
                      outlineOffset: 2,
                    },
                  }}
                >
                  <Box
                    component="img"
                    src={bannerUrl}
                    alt={t('email.comparisonAlt')}
                    sx={{
                      display: 'block',
                      width: '100%',
                      height: 'auto',
                      aspectRatio: '1200 / 630',
                      objectFit: 'contain',
                      backgroundColor: INBOX.surface.raised,
                      borderRadius: `${RADIUS.md}px`,
                      border: `1px solid ${INBOX.border.strong}`,
                      cursor: 'zoom-in',
                    }}
                  />
                </Box>
              </Box>
            )}

            {/* Call to action button */}
            <Box sx={{ pt: 1 }}>
              <Button
                variant="contained"
                href={demoUrl ?? ''}
                disabled={!demoUrl}
                target="_blank"
                rel="noopener noreferrer"
                endIcon={<OpenInNewIcon sx={{ fontSize: 16 }} />}
                sx={{
                  backgroundColor: INBOX.tones.primary,
                  color: INBOX.onTone.primary,
                  px: 3,
                  py: 1,
                  '&:hover': {
                    backgroundColor: alpha(INBOX.tones.primary, 0.88),
                  },
                }}
              >
                {t('email.viewPrototype')}
              </Button>
            </Box>
          </CardContent>
        </Card>
      </Box>
    </Box>
  );
};
