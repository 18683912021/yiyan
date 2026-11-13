/**
 * Token + 用户信息持久化
 *
 * PC 端适配：storage API 替换 Android SharedPreferences。
 * 通过平台适配层自动选择 IPC（Electron）或 localStorage（Web）。
 */
import { ApiError } from '../api/client';
import { storage } from '../platform/storage';
import { verify as verifyApi, getProfile as getProfileApi, type UserProfile } from '../api/auth';

const TOKEN_KEY = 'auth_token';
const PROFILE_KEY = 'auth_profile';

export async function saveToken(token: string): Promise<void> {
  if (typeof token !== 'string' || !token.trim()) throw new Error('登录令牌无效，请重试');
  // A newly authenticated identity must never inherit another account's cache.
  await clearProfile();
  await storage.set(TOKEN_KEY, token);
}

export async function getToken(): Promise<string | null> {
  return storage.get(TOKEN_KEY);
}

export async function clearToken(): Promise<void> {
  await storage.remove(TOKEN_KEY);
}

export async function saveProfile(profile: UserProfile): Promise<void> {
  await storage.set(PROFILE_KEY, JSON.stringify(profile));
}

export async function getProfile(): Promise<UserProfile | null> {
  try {
    const raw = await storage.get(PROFILE_KEY);
    const profile = raw ? JSON.parse(raw) : null;
    return profile && typeof profile.email === 'string' && profile.email.includes('@') ? profile : null;
  } catch {
    return null;
  }
}

export async function clearProfile(): Promise<void> {
  await storage.remove(PROFILE_KEY);
}

export async function verifyToken(): Promise<string | null> {
  try {
    const token = await getToken();
    if (!token) { return null; }
    const data = await verifyApi(token);
    if (!data || typeof data.email !== 'string' || !data.email.includes('@')) throw new ApiError(200, '登录验证返回了无效数据，请重试', 'INVALID_RESPONSE');
    const cached = await getProfile();
    if (cached && cached.email.trim().toLowerCase() !== data.email.trim().toLowerCase()) await clearProfile();
    await refreshProfile(data.email);
    return data.email;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function refreshProfile(expectedEmail?: string): Promise<void> {
  try {
    const result = await getProfileApi(); const profile = result?.user;
    if (!profile || typeof profile.email !== 'string' || !profile.email.includes('@') || (expectedEmail && profile.email.trim().toLowerCase() !== expectedEmail.trim().toLowerCase())) throw new ApiError(200, '账号资料响应无效', 'INVALID_RESPONSE');
    await saveProfile(profile);
  } catch (error) {
    // Profile details are optional, but an explicit authentication rejection is not.
    await clearProfile();
    if (error instanceof ApiError && error.status === 401) throw error;
  }
}
