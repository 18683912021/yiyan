import React from 'react';
import Renderer, {act} from 'react-test-renderer';
import {FlatList, Pressable, TextInput} from 'react-native';
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../src/native/mobile', () => ({native: {}}));
jest.mock('../src/api/client', () => ({api: {get: jest.fn()}}));
import {api} from '../src/api/client';
import {Library} from '../src/ui/Library';
import {Button} from '../src/ui/kit';
const get = api.get as jest.Mock;
const sessions = ['a', 'b'].map(session_id => ({
  session_id,
  title: session_id,
  segment_count: 100,
  status: 'completed',
  tracks: [],
}));
let tree: Renderer.ReactTestRenderer;
const list = (id: string) =>
  tree.root.findAllByType(FlatList).find(node => node.props.testID === id)!;
const button = (title: string) =>
  tree.root.findAllByType(Button).find(node => node.props.title === title)!;
async function tick(ms = 300) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}
async function open(index: number) {
  act(() =>
    list('library-list')
      .props.renderItem({item: sessions[index]})
      .props.onPress(),
  );
  await tick();
}
beforeEach(() => {
  jest.useFakeTimers();
  get.mockReset();
});
afterEach(() => {
  act(() => tree.unmount());
  jest.useRealTimers();
});
test('returning and opening another session ignores the previous delayed response', async () => {
  let resolveOld: (value: any) => void = () => {};
  get.mockImplementation((url: string) =>
    url.includes('/a/segments')
      ? new Promise(resolve => {
          resolveOld = resolve;
        })
      : Promise.resolve(
          url.includes('/b/segments')
            ? {items: [{segment_id: 'b-row'}]}
            : {items: sessions},
        ),
  );
  await act(async () => {
    tree = Renderer.create(<Library translate={() => {}} />);
  });
  await tick();
  await open(0);
  act(() => button('返回').props.onPress());
  await open(1);
  await act(async () => resolveOld({items: [{segment_id: 'old-row'}]}));
  expect(list('library-detail-list').props.data).toEqual([
    {segment_id: 'b-row'},
  ]);
});
test('session search reaches the whole-history endpoint and failed first-page loads can retry', async () => {
  let fail = true;
  get.mockImplementation((url: string) => {
    if (!url.includes('/segments')) return Promise.resolve({items: sessions});
    if (fail) return Promise.reject(new Error('暂时断网'));
    return Promise.resolve({items: [{segment_id: 'matched-row'}]});
  });
  await act(async () => {
    tree = Renderer.create(<Library translate={() => {}} />);
  });
  await tick();
  await open(0);
  fail = false;
  act(() => button('重新加载内容').props.onPress());
  await tick();
  expect(list('library-detail-list').props.data).toHaveLength(1);
  act(() =>
    tree.root
      .findAllByType(TextInput)
      .find(node => node.props.accessibilityLabel === '搜索完整内容')!
      .props.onChangeText('最后一句'),
  );
  await tick();
  expect(get).toHaveBeenLastCalledWith(
    expect.stringContaining('q=' + encodeURIComponent('最后一句')),
    true,
  );
});

test('switching populated sessions to glossaries clears the old row shape before rendering', async () => {
  get.mockImplementation((url: string) =>
    Promise.resolve({
      items: url.startsWith('/api/glossaries')
        ? [{id: 'glossary', name: '产品词汇'}]
        : sessions,
    }),
  );
  await act(async () => {
    tree = Renderer.create(<Library translate={() => {}} />);
  });
  await tick();
  expect(list('library-list').props.data).toHaveLength(2);
  act(() =>
    tree.root
      .findAllByType(Pressable)
      .filter(node => node.props.accessibilityRole === 'tab')[3]!
      .props.onPress(),
  );
  expect(list('library-list').props.data).toEqual([]);
  await tick();
  expect(list('library-list').props.data).toEqual([
    {id: 'glossary', name: '产品词汇'},
  ]);
});
