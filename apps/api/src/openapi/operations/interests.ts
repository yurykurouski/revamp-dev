import { z } from 'zod';
import {
  CreateInterestSchema,
  ErrorResponseWireSchema,
  InterestWireSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const interestOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/interests',
    tag: 'Interests',
    operationId: 'listInterests',
    summary: "The studio's interests",
    description:
      "Every studio member, viewers included. The studio's own interests, newest first, at most 50.",
    responses: {
      '200': {
        description: 'The interests',
        content: { 'application/json': { schema: wire.envelope(z.array(InterestWireSchema)) } },
      },
      '401': 'Unauthenticated',
    },
  },
  {
    method: 'post',
    path: '/interests',
    tag: 'Interests',
    operationId: 'createInterest',
    summary: 'Add an interest in a niche and a city',
    description: lines(
      'Owner and operator. An interest is private to the studio and gives no contact right, priority or reserved',
      'lot (REV-236). A repeat is found by the normalized city (NFC, invisible characters dropped, trimmed,',
      'spaces collapsed, lower-cased in English), so `Vilnius` and ` vilnius ` are the same city. A city of only',
      'invisible characters answers `400`. A studio keeps at most 50 interests; under concurrent requests the cap',
      'is soft.',
    ),
    body: {
      required: true,
      schema: CreateInterestSchema,
      example: { niche: 'dental', city: 'Vilnius' },
    },
    responses: {
      '201': {
        description: 'The new interest',
        content: { 'application/json': { schema: wire.envelope(InterestWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description:
          "`INTEREST_ALREADY_EXISTS` (`details.interestId` is the studio's own interest) or `INTEREST_LIMIT_REACHED` (50)",
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'INTEREST_ALREADY_EXISTS',
                message: 'You already have this interest',
                details: { interestId: '6740a1f09d4e5a0012ab35d0' },
              },
            },
          },
        },
      },
    },
  },
  {
    method: 'delete',
    path: '/interests/{id}',
    tag: 'Interests',
    operationId: 'deleteInterest',
    summary: 'Remove an interest',
    description:
      'Owner and operator. An interest of another studio answers the same `404` as a missing one.',
    parameters: ['ObjectIdPath'],
    responses: {
      '200': 'Ok',
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description: '`INTEREST_NOT_FOUND`: no such interest in the studio',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
];
