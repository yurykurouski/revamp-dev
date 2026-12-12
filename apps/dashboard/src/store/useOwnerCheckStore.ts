import { create } from 'zustand';
import { OWNER_CHECK_KEEP_DAYS } from '../utils/ownerCheck.js';

export const OWNER_CHECK_STORAGE_KEY = 'revamp_owner_check';

/** The check this browser started last (REV-259): the view token is returned once, so only this browser can lead back to the request */
export interface RememberedOwnerCheck {
  viewToken: string;
  domain: string;
  savedAt: string;
}

/** A stored value that is a complete remembered check, or null */
function parseStoredCheck(raw: string | null): RememberedOwnerCheck | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RememberedOwnerCheck> | null;
    if (!value || typeof value !== 'object') return null;
    const { viewToken, domain, savedAt } = value;
    if (typeof viewToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(viewToken)) return null;
    if (typeof domain !== 'string' || !domain) return null;
    if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) return null;
    return { viewToken, domain, savedAt };
  } catch {
    return null;
  }
}

function readCheck(): RememberedOwnerCheck | null {
  try {
    return parseStoredCheck(localStorage.getItem(OWNER_CHECK_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeCheck(check: RememberedOwnerCheck | null): void {
  try {
    if (check) localStorage.setItem(OWNER_CHECK_STORAGE_KEY, JSON.stringify(check));
    else localStorage.removeItem(OWNER_CHECK_STORAGE_KEY);
  } catch {
    // Storage unavailable: the check is remembered until the tab closes
  }
}

/** The remembered check while it is younger than `OWNER_CHECK_KEEP_DAYS`, else null */
export function freshCheck(
  lastCheck: RememberedOwnerCheck | null,
  now: number,
): RememberedOwnerCheck | null {
  if (!lastCheck) return null;
  return now - Date.parse(lastCheck.savedAt) > OWNER_CHECK_KEEP_DAYS * 24 * 60 * 60 * 1000
    ? null
    : lastCheck;
}

interface OwnerCheckState {
  lastCheck: RememberedOwnerCheck | null;
  remember: (viewToken: string, domain: string) => void;
  forget: () => void;
  /** Forgets only when the remembered check is this one (the request page found it gone) */
  forgetToken: (viewToken: string) => void;
}

export const useOwnerCheckStore = create<OwnerCheckState>((set, get) => ({
  lastCheck: readCheck(),
  remember: (viewToken, domain) => {
    const check = { viewToken, domain, savedAt: new Date().toISOString() };
    writeCheck(check);
    set({ lastCheck: check });
  },
  forget: () => {
    writeCheck(null);
    set({ lastCheck: null });
  },
  forgetToken: (viewToken) => {
    if (get().lastCheck?.viewToken === viewToken) get().forget();
  },
}));
