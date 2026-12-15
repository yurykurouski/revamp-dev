import { z } from 'zod';

/** The business niches a lead, lot or interest can have; also the `Niche` schema of the OpenAPI document */
export const NicheEnumSchema = z.enum([
  'dental',
  'auto',
  'legal',
  'beauty',
  'construction',
  'medical',
  'restaurant',
  'fitness',
  'real_estate',
  'other',
]);
