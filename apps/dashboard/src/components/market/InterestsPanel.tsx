import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  IconButton,
  Skeleton,
  TextField,
  Typography,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import { useTranslation } from 'react-i18next';
import { MAX_INTERESTS_PER_STUDIO, type NicheType } from '@revamp/shared-types';
import { CreateInterestSchema } from '@revamp/validation';
import { useAddInterest, useDeleteInterest, useInterests } from '../../hooks/useMarket.js';
import { usePermissions } from '../../hooks/usePermissions.js';
import { NICHES } from '../../i18n/niches.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import { nicheLabel } from '../../utils/marketFormat.js';

/**
 * The studio's interests (REV-236, REV-238): a niche and a city each. Matching lots are marked in the listing. Adding one
 * says nothing about what the platform does with it.
 */
export const InterestsPanel: React.FC = () => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const interests = useInterests();
  const add = useAddInterest();
  const remove = useDeleteInterest();
  const [niche, setNiche] = useState<NicheType>('dental');
  const [city, setCity] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = CreateInterestSchema.safeParse({ niche, city });
    if (!parsed.success) {
      setProblem(t('market.interests.cityRequired'));
      return;
    }
    setProblem(null);
    add.mutate(parsed.data, {
      onSuccess: () => setCity(''),
      onError: (error) => setProblem(marketErrorMessage(t, error)),
    });
  };

  return (
    <Card
      component="section"
      aria-label={t('market.interests.title')}
      sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      <Typography
        variant="overline"
        component="h2"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.interests.title')}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.interests.hint', { max: MAX_INTERESTS_PER_STUDIO })}
      </Typography>

      {interests.isPending ? (
        <Skeleton height={48} />
      ) : interests.isError ? (
        <Alert severity="error">{marketErrorMessage(t, interests.error)}</Alert>
      ) : interests.data.length === 0 ? (
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('market.interests.empty')}
        </Typography>
      ) : (
        <Box
          component="ul"
          sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column' }}
        >
          {interests.data.map((interest) => (
            <Box
              component="li"
              key={interest.id}
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
                py: 0.5,
              }}
            >
              <Typography variant="body2">{`${nicheLabel(t, interest.niche)} · ${interest.city}`}</Typography>
              {canWrite && (
                <IconButton
                  size="small"
                  disabled={remove.isPending}
                  aria-label={t('market.interests.remove', {
                    niche: nicheLabel(t, interest.niche),
                    city: interest.city,
                  })}
                  onClick={() => remove.mutate(interest.id)}
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              )}
            </Box>
          ))}
        </Box>
      )}

      {canWrite && (
        <Box
          component="form"
          onSubmit={submit}
          noValidate
          sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}
        >
          <TextField
            select
            size="small"
            value={niche}
            onChange={(event) => setNiche(event.target.value as NicheType)}
            slotProps={{
              select: { native: true },
              htmlInput: { 'aria-label': t('market.interests.niche') },
            }}
          >
            {NICHES.map((n) => (
              <option key={n} value={n}>
                {t(`niches.${n}`)}
              </option>
            ))}
          </TextField>
          <TextField
            size="small"
            label={t('market.interests.city')}
            value={city}
            onChange={(event) => setCity(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 100 } }}
          />
          {problem && <Alert severity="error">{problem}</Alert>}
          <Button type="submit" variant="outlined" size="small" disabled={add.isPending}>
            {t('market.interests.add')}
          </Button>
        </Box>
      )}
    </Card>
  );
};
