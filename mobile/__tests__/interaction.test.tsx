import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import {Alert, Modal, Pressable, TextInput} from 'react-native';
jest.mock('react-native-safe-area-context', () => {
  const ReactLib = require('react');
  return {
    SafeAreaView: ({children}: any) =>
      ReactLib.createElement(ReactLib.Fragment, null, children),
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('../src/native/mobile', () => ({
  native: {get: jest.fn(async () => null), set: jest.fn(async () => {})},
}));
jest.mock('../src/api/client', () => ({
  api: {get: jest.fn(async () => ({items: []})), stream: jest.fn()},
}));
import {Sheet, Button} from '../src/ui/kit';
import {api} from '../src/api/client';
import {TextTranslation} from '../src/ui/TextTranslation';

test('saving sheets cannot be dismissed by Android back; dismissal works after saving', async () => {
  const close = jest.fn();
  let tree: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <Sheet title="编辑" visible dismissDisabled close={close}>
        <></>
      </Sheet>,
    );
  });
  act(() => tree!.root.findByType(Modal).props.onRequestClose());
  expect(close).not.toHaveBeenCalled();
  await act(async () =>
    tree!.update(
      <Sheet title="编辑" visible close={close}>
        <></>
      </Sheet>,
    ),
  );
  act(() => tree!.root.findByType(Modal).props.onRequestClose());
  expect(close).toHaveBeenCalledTimes(1);
  act(() => tree!.unmount());
});

test('clearing translation requires explicit confirmation and cancellation preserves the draft', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  let tree: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<TextTranslation email="ui@example.test" />);
  });
  const input = () =>
    tree!.root.findAllByType(TextInput).find(node => node.props.multiline)!;
  act(() => input().props.onChangeText('Keep my draft.'));
  const clear = () =>
    tree!.root
      .findAllByType(Pressable)
      .find(node => node.props.accessibilityLabel === '清空原文')!;
  act(() => clear().props.onPress());
  expect(input().props.value).toBe('Keep my draft.');
  const buttons = alert.mock.calls.at(-1)![2]!;
  expect(buttons[0]!.style).toBe('cancel');
  act(() => buttons[1]!.onPress?.());
  expect(input().props.value).toBe('');
  expect(clear().props.disabled).toBe(true);
  act(() => tree!.unmount());
  alert.mockRestore();
});

test('a new library seed detaches the old translation stream before late events arrive', async () => {
  let event: (value: any) => void = () => {};
  let finish: () => void = () => {};
  (api.stream as jest.Mock).mockImplementation((_url, _body, callback) => {
    event = callback;
    return new Promise<void>(resolve => {
      finish = resolve;
    });
  });
  let tree: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<TextTranslation email="race@example.test" />);
  });
  const input = () =>
    tree!.root.findAllByType(TextInput).find(node => node.props.multiline)!;
  act(() => input().props.onChangeText('Old draft'));
  act(() =>
    tree!.root
      .findAllByType(Button)
      .find(node => node.props.title === '翻译')!
      .props.onPress(),
  );
  await act(async () =>
    tree!.update(
      <TextTranslation
        email="race@example.test"
        seed={{text: 'New draft', nonce: 1}}
      />,
    ),
  );
  await act(async () => {
    event({type: 'delta', text: 'Stale output'});
    finish();
  });
  expect(input().props.value).toBe('New draft');
  expect(input().props.editable).toBe(true);
  expect(JSON.stringify(tree!.toJSON())).not.toContain('Stale output');
  act(() => tree!.unmount());
});
