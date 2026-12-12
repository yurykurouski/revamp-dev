import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../middlewares/errorHandler.js';
import { registerUser } from '../auth.service.js';
import { createOwner, parseCreateOwnerArgs, passwordFromStdin } from '../create-owner.js';

vi.mock('../auth.service.js', () => ({ registerUser: vi.fn() }));

const session = {
  token: 'secret-token',
  user: { id: 'u1', email: 'owner@studio.test' },
  organization: { id: 'o1', name: 'Pixel Studio' },
  role: 'owner' as const,
};

describe('parseCreateOwnerArgs (REV-211)', () => {
  it('reads the email, the studio and an optional name', () => {
    expect(
      parseCreateOwnerArgs([
        '--email',
        'a@b.co',
        '--organization',
        'Pixel Studio',
        '--name',
        'Ann',
      ]),
    ).toEqual({
      email: 'a@b.co',
      organizationName: 'Pixel Studio',
      name: 'Ann',
    });
  });

  it.each([
    [['--organization', 'X'], '--email is required'],
    [['--email', 'a@b.co'], '--organization is required'],
    [['--email'], '--email needs a value'],
    [['--email', '--organization', 'X'], '--email needs a value'],
    [['--bogus', '1'], 'Unknown argument --bogus'],
  ])('refuses %j', (argv, message) => {
    expect(() => parseCreateOwnerArgs(argv)).toThrow(message);
  });

  it('refuses a password on the command line, where it would show in the process list', () => {
    expect(() =>
      parseCreateOwnerArgs([
        '--email',
        'a@b.co',
        '--organization',
        'X',
        '--password',
        'hunter2hunter2',
      ]),
    ).toThrow('stdin');
    expect(() => parseCreateOwnerArgs(['--password=hunter2hunter2'])).toThrow('stdin');
  });
});

describe('passwordFromStdin', () => {
  it('removes one trailing line break and keeps spaces', () => {
    expect(passwordFromStdin('correct horse \n')).toBe('correct horse ');
    expect(passwordFromStdin('pw\r\n')).toBe('pw');
    expect(passwordFromStdin('pw')).toBe('pw');
  });
});

describe('createOwner (REV-211)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('registers through the normal path and returns no token and no password', async () => {
    vi.mocked(registerUser).mockResolvedValue(session);
    const result = await createOwner(
      { email: 'Owner@Studio.Test', organizationName: 'Pixel Studio' },
      'correct horse battery',
    );
    expect(registerUser).toHaveBeenCalledWith({
      email: 'owner@studio.test',
      password: 'correct horse battery',
      organizationName: 'Pixel Studio',
    });
    expect(result).toEqual({
      userId: 'u1',
      organizationId: 'o1',
      email: 'owner@studio.test',
      organizationName: 'Pixel Studio',
    });
    expect(JSON.stringify(result)).not.toMatch(/token|correct horse/);
  });

  it('refuses an existing email (409 EMAIL_TAKEN) and passes the error on', async () => {
    vi.mocked(registerUser).mockRejectedValue(
      new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'),
    );
    await expect(
      createOwner({ email: 'owner@studio.test', organizationName: 'X' }, 'correct horse battery'),
    ).rejects.toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('rejects a short password naming the field, never the value', async () => {
    const error = await createOwner(
      { email: 'owner@studio.test', organizationName: 'X' },
      'short1',
    ).catch((e: unknown) => e as AppError);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toBe('Invalid password');
    expect(error.message).not.toContain('short1');
    expect(registerUser).not.toHaveBeenCalled();
  });

  it('rejects a malformed email', async () => {
    await expect(
      createOwner({ email: 'nope', organizationName: 'X' }, 'correct horse battery'),
    ).rejects.toMatchObject({ message: 'Invalid email' });
  });
});
