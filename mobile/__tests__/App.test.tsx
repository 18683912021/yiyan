import React from 'react';
import Renderer, {act} from 'react-test-renderer';
jest.mock('react-native-safe-area-context', () => {
  const ReactLib = require('react');
  const wrapper = ({children}: any) =>
    ReactLib.createElement(ReactLib.Fragment, null, children);
  return {
    SafeAreaProvider: wrapper,
    SafeAreaView: wrapper,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('../src/native/mobile', () => ({
  native: {
    get: jest.fn(async () => null),
    set: jest.fn(async () => {}),
    remove: jest.fn(async () => {}),
    stopMic: jest.fn(async () => {}),
    on: jest.fn(() => ({remove() {}})),
  },
}));
jest.mock('../src/api/auth', () => ({
  getAuthStatus: jest.fn(async () => ({email_enabled: true})),
}));
import App from '../App';
test('fresh install shows translation authentication and no interview or subscription entry', async () => {
  let renderer: Renderer.ReactTestRenderer;
  await act(async () => {
    renderer = Renderer.create(<App />);
  });
  const content = JSON.stringify(renderer!.toJSON());
  expect(content).toContain('登录译言');
  expect(content).toContain('注册账号');
  expect(content).toContain('连接设置');
  expect(content).not.toContain('面试');
  expect(content).not.toContain('购买');
  await act(async () => renderer!.unmount());
});
