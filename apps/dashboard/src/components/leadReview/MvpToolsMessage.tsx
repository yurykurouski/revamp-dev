import React, { useLayoutEffect, useRef } from 'react';
import { Alert, type AlertProps } from '@mui/material';
import { useRevealInToolsPanel } from './FloatingToolsPanel.js';

type MvpToolsMessageProps = Pick<AlertProps, 'severity' | 'onClose' | 'children'> & {
  'data-testid': string;
};

/**
 * The result or error of a change in the Design tools panel. The panel's content scrolls and the message can
 * appear outside its visible part, so it is scrolled into view once, when it mounts (REV-318).
 */
export const MvpToolsMessage: React.FC<MvpToolsMessageProps> = (props) => {
  const ref = useRef<HTMLDivElement>(null);
  const reveal = useRevealInToolsPanel();
  useLayoutEffect(() => {
    if (ref.current) reveal(ref.current);
  }, [reveal]);
  return <Alert ref={ref} sx={{ py: 0 }} {...props} />;
};
