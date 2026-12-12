import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import SearchIcon from '@mui/icons-material/Search';
import MyLocationIcon from '@mui/icons-material/MyLocation';
import { DiscoveryProvider, NicheType } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import type { DiscoverySearch } from '../../hooks/useDiscoverySearch.js';
import { NICHES, NICHE_EMOJI } from '../../i18n/niches.js';
import { DiscoveryDrawerFooter } from '../DiscoveryDrawerFooter.js';

const PROVIDERS: DiscoveryProvider[] = ['osm', 'google'];

interface DiscoveryWhereFormProps {
  search: DiscoverySearch;
  /** The location field, which takes focus once the drawer has slid in */
  locationRef: React.Ref<HTMLInputElement>;
}

/** The Where step: the search form (REV-78) */
export const DiscoveryWhereForm: React.FC<DiscoveryWhereFormProps> = ({ search, locationRef }) => {
  const { t } = useTranslation();
  const busy = search.isStarting;

  return (
    <Box
      component="form"
      onSubmit={search.submit}
      sx={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
    >
      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          overflowY: 'auto',
          px: 3,
          py: 3,
          display: 'flex',
          flexDirection: 'column',
          gap: 2.5,
        }}
      >
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('discovery.subtitle')}
        </Typography>
        {search.formError && <Alert severity="error">{search.formError}</Alert>}

        <FormControl fullWidth disabled={busy}>
          <InputLabel id="discovery-provider-label">{t('discovery.providerLabel')}</InputLabel>
          <Select
            labelId="discovery-provider-label"
            label={t('discovery.providerLabel')}
            value={search.form.provider}
            onChange={(e) => search.setField('provider', e.target.value as DiscoveryProvider)}
          >
            {PROVIDERS.map((p) => (
              <MenuItem key={p} value={p}>
                {t(`discovery.providers.${p}`)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <TextField
          label={t('discovery.locationLabel')}
          placeholder={t('discovery.locationPlaceholder')}
          value={search.form.location}
          onChange={(e) => search.setField('location', e.target.value)}
          fullWidth
          required
          inputRef={locationRef}
          disabled={busy || search.isDetecting}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <PlaceOutlinedIcon color="action" />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={t('discovery.detectLocation')}>
                    <span>
                      <IconButton
                        edge="end"
                        onClick={search.detectLocation}
                        disabled={busy || search.isDetecting}
                        aria-label={t('discovery.detectLocation')}
                      >
                        {search.isDetecting ? <CircularProgress size={20} /> : <MyLocationIcon />}
                      </IconButton>
                    </span>
                  </Tooltip>
                </InputAdornment>
              ),
            },
          }}
        />

        <FormControl fullWidth disabled={busy}>
          <InputLabel id="discovery-niche-label">{t('addLead.nicheLabel')}</InputLabel>
          <Select
            labelId="discovery-niche-label"
            label={t('addLead.nicheLabel')}
            value={search.form.niche}
            onChange={(e) => search.setField('niche', e.target.value as NicheType)}
          >
            {NICHES.map((n) => (
              <MenuItem key={n} value={n}>
                {NICHE_EMOJI[n]} {t(`nichesDetailed.${n}`)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>

        <Box sx={{ display: 'flex', gap: 2, flexDirection: { xs: 'column', sm: 'row' } }}>
          <TextField
            label={t('discovery.keywordLabel')}
            placeholder={t('discovery.keywordPlaceholder')}
            value={search.form.keyword}
            onChange={(e) => search.setField('keyword', e.target.value)}
            fullWidth
            required={search.form.niche === 'other'}
            disabled={busy}
            helperText={
              search.form.niche === 'other'
                ? t('discovery.keywordRequiredHelper')
                : t('discovery.keywordHelper')
            }
          />
          <TextField
            label={t('discovery.limitLabel')}
            type="number"
            value={search.form.limit}
            onChange={(e) => search.setField('limit', e.target.value)}
            disabled={busy}
            helperText={t('discovery.limitHelper')}
            sx={{ width: { xs: '100%', sm: 160 }, flexShrink: 0 }}
            slotProps={{
              htmlInput: { min: 1, max: 100 },
            }}
          />
        </Box>
      </Box>

      <DiscoveryDrawerFooter>
        <Button onClick={search.close} color="inherit" sx={{ fontWeight: 600 }}>
          {t('addLead.cancel')}
        </Button>
        <Button
          type="submit"
          variant="contained"
          disabled={busy}
          startIcon={busy ? <CircularProgress size={18} color="inherit" /> : <SearchIcon />}
          sx={{ px: 2 }}
        >
          {busy ? t('discovery.starting') : t('discovery.start')}
        </Button>
      </DiscoveryDrawerFooter>
    </Box>
  );
};
