/**
 * 认证 API —— 邮箱验证码登录 / 注册 / Token 校验 / 用户信息
 *
 * 从 RN 项目零改动迁移。
 */
import {api} from './client';

export interface UserProfile {
  email: string;
  name: string;
}

export interface SendCodeResult {
  ok: boolean;
  message: string;
  cooldown: number;
}
export interface CheckEmailResult {
  ok: boolean;
  exists: boolean;
  has_password?: boolean;
}
export interface AuthStatus {
  ok: boolean;
  email_enabled: boolean;
  registration_enabled?: boolean;
  password_login_enabled?: boolean;
  code_login_enabled?: boolean;
  resend_cooldown?: number;
  missing_configuration?: string[];
  message?: string;
}
export interface LoginResult {
  ok: boolean;
  token: string;
  email: string;
  is_new?: boolean;
  expires_in: number;
  expires_at: number;
}
export interface VerifyResult {
  ok: boolean;
  email: string;
}
export interface ProfileResult {
  ok: boolean;
  user: UserProfile;
}

export function sendCode(
  email: string,
  purpose: 'login' | 'register' | 'reset' = 'login',
): Promise<SendCodeResult> {
  return api.post('/api/auth/send-code', {email, purpose}, false, {
    timeoutMs: 30000,
  });
}

export function getAuthStatus(): Promise<AuthStatus> {
  return api.get('/api/auth/status');
}

export function checkEmail(email: string): Promise<CheckEmailResult> {
  return api.post('/api/auth/check-email', {email});
}

export function login(email: string, code: string): Promise<LoginResult> {
  return api.post('/api/auth/login', {email, code, purpose: 'login'});
}

export function loginPassword(
  email: string,
  password: string,
): Promise<LoginResult> {
  return api.post('/api/auth/login-password', {email, password});
}

export function register(
  email: string,
  code: string,
  password: string,
): Promise<LoginResult> {
  return api.post('/api/auth/register', {
    email,
    code,
    password,
    purpose: 'register',
  });
}

export function verify(token: string): Promise<VerifyResult> {
  return api.post('/api/auth/verify', {token});
}

export function getProfile(): Promise<ProfileResult> {
  return api.get<ProfileResult>('/api/user/profile', true);
}

export function updateProfile(data: {name?: string}): Promise<ProfileResult> {
  return api.put<ProfileResult>('/api/user/profile', data, true);
}

export function resetPassword(
  email: string,
  code: string,
  password: string,
): Promise<{ok: boolean; message: string}> {
  return api.post('/api/auth/reset-password', {email, code, password});
}
