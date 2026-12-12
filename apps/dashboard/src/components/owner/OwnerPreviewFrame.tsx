import React from 'react';
import { Box } from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * The owner's prototype in a sandboxed frame (REV-259, root rule 3.2.3): `allow-scripts allow-same-origin` and no
 * referrer. The page is model-written HTML hosted on its own origin; the dashboard adds nothing to it and listens to
 * nothing from it. The caller passes only a URL `safePreviewUrl` accepted.
 */
export const OwnerPreviewFrame: React.FC<{ url: string; domain: string }> = ({ url, domain }) => {
  const { t } = useTranslation();
  return (
    <Box
      sx={{
        height: '70vh',
        border: 1,
        borderColor: 'border.subtle',
        borderRadius: 1,
        overflow: 'hidden',
        backgroundColor: 'background.paper',
      }}
    >
      <iframe
        src={url}
        title={t('ownerCheck.preview.frameTitle', { domain })}
        sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer"
        loading="lazy"
        style={{ width: '100%', height: '100%', border: 'none' }}
      />
    </Box>
  );
};
