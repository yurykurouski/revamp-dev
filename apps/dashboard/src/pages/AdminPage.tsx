import React, { useState } from 'react';
import { Box, Tab, Tabs, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { AdminLotsTab } from '../components/admin/AdminLotsTab.js';
import { DemandTab } from '../components/admin/DemandTab.js';
import { PlatformOutboxTab } from '../components/admin/PlatformOutboxTab.js';
import { PrivacyTab } from '../components/admin/PrivacyTab.js';
import { ScansTab } from '../components/admin/ScansTab.js';
import { SimulationTab } from '../components/admin/SimulationTab.js';

const TABS = ['demand', 'scans', 'outbox', 'lots', 'simulation', 'privacy'] as const;
type AdminTab = (typeof TABS)[number];

/**
 * The platform admin's page (REV-238): demand, scans, the simulated outbox, lots, the market simulation and data-subject requests (REV-295). The route guard (`RequireAdmin`) keeps everyone else
 * out and the API answers 403 to them; only the open tab loads its data.
 */
export const AdminPage: React.FC = () => {
  const { t } = useTranslation();
  const [tab, setTab] = useState<AdminTab>('demand');
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <Box>
        <Typography variant="h5" component="h1">
          {t('admin.title')}
        </Typography>
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('admin.subtitle')}
        </Typography>
      </Box>
      <Tabs
        value={tab}
        onChange={(_event, value: AdminTab) => setTab(value)}
        aria-label={t('admin.tabs.label')}
      >
        {TABS.map((name) => (
          <Tab
            key={name}
            value={name}
            label={t(`admin.tabs.${name}`)}
            id={`admin-tab-${name}`}
            aria-controls={`admin-panel-${name}`}
          />
        ))}
      </Tabs>
      <Box role="tabpanel" id={`admin-panel-${tab}`} aria-labelledby={`admin-tab-${tab}`}>
        {tab === 'demand' && <DemandTab />}
        {tab === 'scans' && <ScansTab />}
        {tab === 'outbox' && <PlatformOutboxTab />}
        {tab === 'lots' && <AdminLotsTab />}
        {tab === 'simulation' && <SimulationTab />}
        {tab === 'privacy' && <PrivacyTab />}
      </Box>
    </Box>
  );
};
