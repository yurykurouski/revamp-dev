import { Box, Chip, Typography } from '@mui/material';
import type { FilterOption } from '../../utils/reviewQueue.js';

interface FilterChipsProps<T extends string> {
  label: string;
  group: string;
  options: readonly FilterOption<T>[];
  picked: readonly T[];
  optionLabel: (value: T) => string;
  onToggle: (value: T) => void;
}

/** One quick-filter group: a toggle chip per value, with how many of the bucket's leads have it */
export const FilterChips = <T extends string>({
  label,
  group,
  options,
  picked,
  optionLabel,
  onToggle,
}: FilterChipsProps<T>) => (
  <Box
    role="group"
    aria-label={label}
    data-filter-group={group}
    sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}
  >
    <Typography
      variant="caption"
      sx={{
        color: 'text.secondary',
        minWidth: 44,
      }}
    >
      {label}
    </Typography>
    {options.map(({ value, count }) => {
      const on = picked.includes(value);
      return (
        <Chip
          key={value}
          data-filter={value}
          size="small"
          clickable
          aria-pressed={on}
          aria-label={`${optionLabel(value)} (${count})`}
          color={on ? 'primary' : 'default'}
          variant={on ? 'filled' : 'outlined'}
          onClick={() => onToggle(value)}
          label={
            <>
              {optionLabel(value)}
              <Box
                component="span"
                sx={{ ml: 0.75, opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}
              >
                {count}
              </Box>
            </>
          }
        />
      );
    })}
  </Box>
);
