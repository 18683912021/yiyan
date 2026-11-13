import {useEffect, useState} from 'react';
import {Keyboard, Platform, useWindowDimensions} from 'react-native';
export function useLayout() {
  const {width, height, fontScale} = useWindowDimensions();
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboard(true),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboard(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return {
    width,
    height,
    fontScale,
    keyboard,
    landscape: width > height,
    compact: width < 380 || height < 700,
    gutter: width < 380 ? 16 : width >= 768 ? 28 : 20,
  };
}
