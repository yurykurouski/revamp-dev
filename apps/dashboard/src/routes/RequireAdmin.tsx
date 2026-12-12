import React, { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { authApi } from '../api/client.js';
import { useAuthStore } from '../store/useAuthStore.js';
import { ROUTES } from './paths.js';

/**
 * The Admin page is for platform admins (REV-238); anyone else goes to the queue, as for an unknown path, and the API
 * answers 403 to them anyway. The flag comes from `GET /auth/me`; when the stored session does not carry it yet this
 * asks once and shows nothing meanwhile, so the page never flashes for a user who is not an admin.
 */
export const RequireAdmin: React.FC = () => {
  const platformAdmin = useAuthStore((s) => s.session?.platformAdmin);
  const token = useAuthStore((s) => s.session?.token);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    if (platformAdmin !== undefined || !token) return;
    let live = true;
    authApi
      .me()
      .then((context) => {
        if (live && useAuthStore.getState().session?.token === token)
          useAuthStore.getState().updateSession(context);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setAsked(true);
      });
    return () => {
      live = false;
    };
  }, [platformAdmin, token]);

  if (platformAdmin === true) return <Outlet />;
  if (platformAdmin === false || asked) return <Navigate to={ROUTES.queue} replace />;
  return null;
};
