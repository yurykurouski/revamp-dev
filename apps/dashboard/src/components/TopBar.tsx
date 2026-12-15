import React, { useEffect, useState } from 'react';
import {
  AppBar,
  Box,
  Button,
  IconButton,
  InputAdornment,
  TextField,
  Toolbar,
  Tooltip,
  useMediaQuery,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import CloseIcon from '@mui/icons-material/Close';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { useLeadFilterStore } from '../store/useLeadFilterStore.js';
import { useDiscoveryStore } from '../store/useDiscoveryStore.js';
import { usePermissions } from '../hooks/usePermissions.js';
import { DiscoveryButton } from './DiscoveryButton.js';
import { DiscoveryIndicator } from '../hooks/useDiscovery.js';
import { activeRailPage, ROUTES } from '../routes/paths.js';
import { ariaKeyShortcuts, getShortcut } from '../utils/shortcuts.js';
import { KeyCaps, ShortcutTitle } from './KeyCaps.js';

/** The top bar's height in px: `MAIN_FILL_HEIGHT` (Layout) subtracts it, so change it only here */
export const TOP_BAR_HEIGHT = 56;

interface TopBarProps {
  discovery: DiscoveryIndicator;
  discoveryNewCount: number;
  /** The search field, so the `/` shortcut can focus it (REV-47) */
  searchRef?: React.Ref<HTMLInputElement>;
  /** Counts `/` presses: on a phone the search is an icon, and a press opens it (REV-214) */
  searchFocusRequest?: number;
}

/**
 * The review-queue top bar (REV-76): lead search, "Find businesses" and "Add lead". Language and theme
 * live on the Settings page.
 */
export const TopBar: React.FC<TopBarProps> = ({
  discovery,
  discoveryNewCount,
  searchRef,
  searchFocusRequest = 0,
}) => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const searchQuery = useLeadFilterStore((s) => s.searchQuery);
  const setSearchQuery = useLeadFilterStore((s) => s.setSearchQuery);
  const openAddModal = useLeadFilterStore((s) => s.openAddModal);
  const openDiscovery = useDiscoveryStore((s) => s.open);
  const [searchFocused, setSearchFocused] = useState(false);
  // On a phone the field would shrink to an unusable stub, so it is an icon that opens a full-width row
  const compact = useMediaQuery((theme: Theme) => theme.breakpoints.down('sm'));
  const [searchOpen, setSearchOpen] = useState(false);
  const showField = !compact || searchOpen || searchQuery !== '';

  useEffect(() => {
    if (searchFocusRequest > 0) setSearchOpen(true);
  }, [searchFocusRequest]);

  const handleSearch = (value: string) => {
    setSearchQuery(value);
    // Search results live on the lead pages; from Settings the search goes to All leads
    if (value && activeRailPage(pathname) === 'settings') navigate(ROUTES.leads);
  };

  return (
    <AppBar position="static">
      <Toolbar
        sx={{
          justifyContent: 'space-between',
          gap: 2,
          px: { xs: 2, md: 3 },
          minHeight: { xs: TOP_BAR_HEIGHT, sm: TOP_BAR_HEIGHT },
        }}
      >
        {!showField && (
          <Tooltip title={t('topBar.openSearch')}>
            <IconButton
              aria-label={t('topBar.openSearch')}
              onClick={() => setSearchOpen(true)}
              sx={{ flexShrink: 0 }}
            >
              <SearchIcon />
            </IconButton>
          </Tooltip>
        )}
        {showField && (
          <TextField
            type="search"
            placeholder={t('topBar.searchPlaceholder')}
            size="small"
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            inputRef={searchRef}
            autoFocus={compact && searchOpen}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            sx={{ width: { xs: '100%', md: 440 }, minWidth: 0 }}
            slotProps={{
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon sx={{ color: 'text.secondary', fontSize: 18 }} />
                  </InputAdornment>
                ),
                // The `/` hint (REV-97) makes way for the text and the caret
                endAdornment:
                  !searchQuery && !searchFocused ? (
                    <InputAdornment position="end">
                      <KeyCaps shortcut="focusSearch" />
                    </InputAdornment>
                  ) : undefined,
              },

              htmlInput: {
                'aria-label': t('topBar.searchLabel'),
                'aria-keyshortcuts': ariaKeyShortcuts(getShortcut('focusSearch')),
              },
            }}
          />
        )}
        {compact && showField && (
          <IconButton
            aria-label={t('topBar.closeSearch')}
            onClick={() => {
              setSearchQuery('');
              setSearchOpen(false);
            }}
            sx={{ flexShrink: 0 }}
          >
            <CloseIcon />
          </IconButton>
        )}

        {/* An open search takes the whole row on a phone; the actions come back when it closes */}
        <Box
          sx={{
            display: { xs: showField && compact ? 'none' : 'flex', sm: 'flex' },
            alignItems: 'center',
            gap: 1,
            flexShrink: 0,
          }}
        >
          {/* A viewer reads only (REV-207): discovery and adding leads are for owners and operators */}
          {canWrite && (
            <>
              {/* Local business discovery (REV-27) with background search progress (REV-40) */}
              <DiscoveryButton
                indicator={discovery}
                newCount={discoveryNewCount}
                onClick={openDiscovery}
              />
              <Tooltip title={<ShortcutTitle label={t('topBar.addLead')} shortcut="addLead" />}>
                <Button
                  variant="contained"
                  color="primary"
                  startIcon={<AddIcon />}
                  onClick={openAddModal}
                  aria-keyshortcuts={ariaKeyShortcuts(getShortcut('addLead'))}
                  sx={{ whiteSpace: 'nowrap' }}
                >
                  {t('topBar.addLead')}
                </Button>
              </Tooltip>
            </>
          )}
        </Box>
      </Toolbar>
    </AppBar>
  );
};
