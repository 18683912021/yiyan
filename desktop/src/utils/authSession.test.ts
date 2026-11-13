import { describe, expect, it, vi } from 'vitest';
import { resolveStartupAccount } from './authSession';
describe('startup account boundary', () => {
  it('clears completed desktop captions before exposing a new login after expiry', async () => {
    let oldCaption = 'previous account';
    let token: string | null = 'expired'; let profile: string | null = 'previous account'; const order: string[] = [];
    const clear = vi.fn(async () => { oldCaption = ''; order.push('desktop'); });
    const clearIdentity = vi.fn(async () => { token = null; profile = null; order.push('identity'); });
    expect(await resolveStartupAccount(async () => null, clear, clearIdentity)).toBe('signed-out');
    expect(clear).toHaveBeenCalledOnce(); expect(oldCaption).toBe('');
    expect(clearIdentity).toHaveBeenCalledOnce(); expect(token).toBeNull(); expect(profile).toBeNull(); expect(order).toEqual(['desktop', 'identity']);
  });
  it('keeps unconfirmed captions in the old workspace and does not permit an identity switch', async () => {
    const clear = vi.fn(async () => { throw new Error('UNSAVED_TRANSCRIPT: 保存尚未确认'); });
    const clearIdentity = vi.fn(async () => {});
    expect(await resolveStartupAccount(async () => null, clear, clearIdentity)).toBe('preserve-transcript');
    expect(clear).toHaveBeenCalledOnce();
    expect(clearIdentity).not.toHaveBeenCalled();
    // No discard flag is ever supplied by startup verification.
    expect(clear.mock.calls[0]).toEqual([]);
  });
  it('preserves desktop state for a verified account or an unreachable authentication service', async () => {
    const clear = vi.fn(async () => {}); const clearIdentity = vi.fn(async () => {});
    expect(await resolveStartupAccount(async () => 'current@example.test', clear, clearIdentity)).toBe('authenticated');
    await expect(resolveStartupAccount(async () => { throw new Error('network unavailable'); }, clear, clearIdentity)).rejects.toThrow('network unavailable');
    expect(clear).not.toHaveBeenCalled(); expect(clearIdentity).not.toHaveBeenCalled();
  });
  it('does not expose the login screen when identity cache deletion fails', async () => {
    await expect(resolveStartupAccount(async () => null, async () => {}, async () => { throw new Error('storage unavailable'); })).rejects.toThrow('storage unavailable');
  });
});
