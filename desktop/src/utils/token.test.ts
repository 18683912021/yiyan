import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { storage } from '../platform/storage';
import { refreshProfile, saveToken, verifyToken } from './token';
const mocked = vi.hoisted(() => ({ get: vi.fn(), verify: vi.fn(), profile: vi.fn() }));
vi.mock('../platform/storage', () => ({ storage: { get: mocked.get, set: vi.fn(), remove: vi.fn() } }));
vi.mock('../api/auth', () => ({ verify: mocked.verify, getProfile: mocked.profile }));
beforeEach(() => { mocked.get.mockResolvedValue('saved-token'); mocked.profile.mockResolvedValue({ user: null }); mocked.verify.mockReset(); });
describe('startup authentication', () => {
  it('preserves a saved login on network errors instead of presenting it as logged out', async () => {
    mocked.verify.mockRejectedValue(new ApiError(0, '无法连接服务', 'NETWORK_ERROR'));
    await expect(verifyToken()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
  it('treats only an explicit 401 or a missing token as unauthenticated', async () => {
    mocked.verify.mockRejectedValue(new ApiError(401, '登录已过期'));
    await expect(verifyToken()).resolves.toBeNull();
    mocked.get.mockResolvedValue(null); mocked.verify.mockClear(); await expect(verifyToken()).resolves.toBeNull(); expect(mocked.verify).not.toHaveBeenCalled();
  });
  it('opens the account when verification succeeds even if optional profile refresh is offline', async () => {
    mocked.verify.mockResolvedValue({ email: 'user@example.com' }); mocked.profile.mockRejectedValue(new Error('offline'));
    await expect(verifyToken()).resolves.toBe('user@example.com');
  });
});

describe('account profile isolation', () => {
  it('clears the previous identity before persisting a newly authenticated token', async () => {
    vi.mocked(storage.remove).mockClear(); vi.mocked(storage.set).mockClear();
    await saveToken('new-account-token');
    expect(storage.remove).toHaveBeenCalledWith('auth_profile');
    expect(storage.set).toHaveBeenCalledWith('auth_token', 'new-account-token');
    expect(vi.mocked(storage.remove).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(storage.set).mock.invocationCallOrder[0]!);
  });
  it('rejects explicit profile authentication failures rather than hiding them as optional metadata', async () => {
    mocked.profile.mockRejectedValue(new ApiError(401, '登录凭证已失效'));
    await expect(refreshProfile('user@example.com')).rejects.toMatchObject({ status: 401 });
  });
  it('does not cache a profile belonging to another email', async () => {
    vi.mocked(storage.set).mockClear();
    mocked.profile.mockResolvedValue({ user: { email: 'someone-else@example.com' } });
    await refreshProfile('user@example.com');
    expect(storage.set).not.toHaveBeenCalled();
    expect(storage.remove).toHaveBeenCalledWith('auth_profile');
  });
  it('does not reinterpret a malformed successful verification as logged out', async () => {
    mocked.verify.mockResolvedValue({ ok: true });
    await expect(verifyToken()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});
