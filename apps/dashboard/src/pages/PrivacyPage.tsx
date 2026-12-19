import React from 'react';
import { Alert } from '@mui/material';
import { useTranslation } from 'react-i18next';
import notice from '../../../../docs/legal/privacy-notice.md?raw';
import { MarkdownDocument } from '../components/legal/MarkdownDocument.js';
import { parseMarkdown } from '../components/legal/markdown.js';
import { PublicPageShell } from '../components/owner/PublicPageShell.js';

/** The notice's own title (its first `#` heading), shown as the page's one `h1` */
const NOTICE_TITLE = (() => {
  const heading = parseMarkdown(notice).find(
    (block) => block.type === 'heading' && block.level === 1,
  );
  return heading?.type === 'heading' ? heading.text : 'Privacy notice';
})();

/**
 * The public privacy notice (REV-176): `docs/legal/privacy-notice.md` is the one source, bundled with the dashboard and
 * rendered by `MarkdownDocument`, so the page and the repository's document cannot differ. English only; the other
 * languages get a note saying so.
 */
export const PrivacyPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  return (
    <PublicPageShell title={NOTICE_TITLE} wide hidePrivacyLink>
      {i18n.language !== 'en' && <Alert severity="info">{t('legal.englishOnlyNote')}</Alert>}
      <div lang="en">
        <MarkdownDocument source={notice} skipFirstHeading1 />
      </div>
    </PublicPageShell>
  );
};
