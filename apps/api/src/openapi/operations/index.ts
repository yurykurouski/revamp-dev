import type { OperationDef } from '../types.js';
import { healthOperations } from './health.js';
import { authOperations } from './auth.js';
import { leadOperations } from './leads.js';
import { documentationOperations } from './documentation.js';

/** Every operation of the API, in the order the document lists them (one entry per Express route) */
export const OPERATIONS: readonly OperationDef[] = [
  ...healthOperations,
  ...documentationOperations,
  ...authOperations,
  ...leadOperations,
];
