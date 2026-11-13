import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {languages} from '../translation/types';
import {useLayout} from './layout';
export const c = {
  bg: '#F5F4EF',
  paper: '#FFFFFF',
  ink: '#24382D',
  muted: '#657368',
  green: '#365E49',
  soft: '#E7EDE5',
  line: '#DDE2D9',
  danger: '#A74B3F',
  warm: '#F4EADF',
};
export const s = StyleSheet.create({
  page: {flex: 1, backgroundColor: c.bg},
  content: {
    padding: 22,
    paddingBottom: 32,
    gap: 18,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  row: {flexDirection: 'row', alignItems: 'center', gap: 10},
  spread: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {fontSize: 26, fontWeight: '700', letterSpacing: -1, color: c.ink},
  heading: {fontSize: 19, fontWeight: '600', color: c.ink},
  body: {fontSize: 15, lineHeight: 24, color: c.ink},
  muted: {fontSize: 13, lineHeight: 21, color: c.muted},
  label: {fontSize: 12, fontWeight: '600', color: c.muted, letterSpacing: 0.4},
  card: {
    backgroundColor: c.paper,
    borderRadius: 16,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: c.line,
  },
  input: {
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.paper,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 13,
    fontSize: 16,
    color: c.ink,
    minHeight: 52,
  },
  button: {
    minHeight: 48,
    borderRadius: 14,
    paddingHorizontal: 18,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
    backgroundColor: c.green,
  },
  buttonText: {fontSize: 15, fontWeight: '600', color: '#FFFFFF'},
  secondary: {backgroundColor: c.soft},
  danger: {backgroundColor: '#F5E7E3'},
  chip: {
    paddingHorizontal: 15,
    paddingVertical: 11,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.paper,
  },
  divider: {height: 1, backgroundColor: c.line},
});
export function Button({
  title,
  onPress,
  kind = 'primary',
  disabled,
  busy,
  compact,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{disabled: disabled || busy, busy}}
      disabled={disabled || busy}
      onPress={onPress}
      style={({pressed}) => [
        s.button,
        kind === 'secondary' && s.secondary,
        kind === 'danger' && s.danger,
        compact && {paddingHorizontal: 12},
        {opacity: disabled ? 0.45 : pressed ? 0.78 : 1, flexShrink: 1},
      ]}>
      {busy && (
        <ActivityIndicator
          size="small"
          color={kind === 'primary' ? '#FFF' : c.green}
        />
      )}
      <Text
        style={[
          s.buttonText,
          {flexShrink: 1, textAlign: 'center'},
          kind !== 'primary' && {color: kind === 'danger' ? c.danger : c.green},
        ]}>
        {title}
      </Text>
    </Pressable>
  );
}
export function Field({
  label,
  error,
  hint,
  ...props
}: TextInputProps & {label?: string; error?: string; hint?: string}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{gap: 7, minWidth: 0}}>
      {label && <Text style={s.label}>{label}</Text>}
      <TextInput
        accessibilityLabel={label || props.placeholder}
        accessibilityHint={error || hint}
        placeholderTextColor={c.muted}
        selectionColor={c.green}
        {...props}
        onFocus={event => {
          setFocused(true);
          props.onFocus?.(event);
        }}
        onBlur={event => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        style={[
          s.input,
          props.multiline && {textAlignVertical: 'top'},
          props.style,
          focused && {borderColor: c.green, backgroundColor: '#FAFCF8'},
          props.editable === false && {opacity: 0.6},
          !!error && {borderColor: c.danger},
        ]}
      />
      {!!(error || hint) && (
        <Text
          accessibilityLiveRegion={error ? 'polite' : 'none'}
          style={[s.muted, error ? {color: c.danger} : undefined]}>
          {error || hint}
        </Text>
      )}
    </View>
  );
}
export function Header({
  title,
  subtitle,
  back,
}: {
  title: string;
  subtitle?: string;
  back?: () => void;
}) {
  const layout = useLayout();
  return (
    <View style={{gap: 9, flexShrink: 1}}>
      {back && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          onPress={back}
          style={{minHeight: 44, justifyContent: 'center'}}>
          <Text style={{color: c.green, fontSize: 16}}>‹ 返回</Text>
        </Pressable>
      )}
      <Text
        style={[
          s.title,
          {fontSize: layout.compact || layout.landscape ? 23 : 28},
        ]}>
        {title}
      </Text>
      {subtitle && !layout.keyboard && !layout.landscape && (
        <Text style={s.muted}>{subtitle}</Text>
      )}
    </View>
  );
}
export function Brand() {
  return (
    <View style={s.row}>
      <Image
        source={require('../assets/brand.png')}
        style={{height: 42, width: 42}}
        accessibilityLabel="译言标志"
      />
      <View>
        <Text style={[s.heading, {letterSpacing: 3}]}>译言</Text>
        <Text style={[s.muted, {fontSize: 11}]}>把语言，变成理解</Text>
      </View>
    </View>
  );
}
export function Page({
  children,
  scroll = true,
  header,
  footer,
  scrollRef,
}: {
  children: React.ReactNode;
  scroll?: boolean;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  scrollRef?: React.Ref<ScrollView>;
}) {
  const insets = useSafeAreaInsets();
  const layout = useLayout();
  return (
    <KeyboardAvoidingView
      style={s.page}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={insets.top}>
      {header && (
        <View
          style={{
            paddingHorizontal: layout.gutter,
            width: '100%',
            maxWidth: 820,
            alignSelf: 'center',
            paddingTop: layout.compact || layout.keyboard ? 8 : 14,
            paddingBottom: layout.compact || layout.keyboard ? 8 : 12,
            gap: layout.compact || layout.keyboard ? 8 : 12,
            borderBottomWidth: 1,
            borderColor: c.line,
          }}>
          {header}
        </View>
      )}
      {scroll ? (
        <ScrollView
          ref={scrollRef}
          style={{flex: 1}}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[
            s.content,
            {
              padding: layout.gutter,
              gap: layout.compact ? 14 : 18,
              maxWidth: 820,
            },
          ]}
          automaticallyAdjustKeyboardInsets={false}>
          {children}
        </ScrollView>
      ) : (
        children
      )}
      {footer && (
        <View
          style={{
            paddingHorizontal: layout.gutter,
            width: '100%',
            maxWidth: 820,
            alignSelf: 'center',
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: c.line,
          }}>
          {footer}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}
export function Sheet({
  title,
  visible,
  close,
  children,
  dismissDisabled = false,
}: {
  title: string;
  visible: boolean;
  close: () => void;
  children: React.ReactNode;
  dismissDisabled?: boolean;
}) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const dismiss = () => {
    if (!dismissDisabled) {
      Keyboard.dismiss();
      close();
    }
  };
  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      supportedOrientations={['portrait', 'landscape-left', 'landscape-right']}
      onRequestClose={dismiss}>
      <KeyboardAvoidingView
        style={{
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: '#1B302D66',
        }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Pressable
          accessible={false}
          importantForAccessibility="no"
          disabled={dismissDisabled}
          style={StyleSheet.absoluteFill}
          onPress={dismiss}
        />
        <SafeAreaView
          edges={['bottom']}
          style={{
            maxHeight: layout.height - insets.top - 12,
            width: '100%',
            maxWidth: 720,
            alignSelf: 'center',
            flexShrink: 1,
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
            backgroundColor: c.bg,
          }}>
          <View
            style={[
              s.spread,
              {
                paddingLeft: 22,
                paddingRight: 12,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderColor: c.line,
              },
            ]}>
            <Text accessibilityRole="header" style={[s.heading, {flex: 1}]}>
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`关闭${title}`}
              disabled={dismissDisabled}
              accessibilityState={{disabled: dismissDisabled}}
              onPress={dismiss}
              style={({pressed}) => ({
                width: 48,
                height: 48,
                borderRadius: 24,
                opacity: dismissDisabled ? 0.4 : 1,
                backgroundColor: pressed ? c.soft : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
              })}>
              <Text style={{fontSize: 28, lineHeight: 32, color: c.muted}}>
                ×
              </Text>
            </Pressable>
          </View>
          <ScrollView
            style={{flexShrink: 1}}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={[
              s.content,
              {padding: layout.gutter, paddingBottom: 20},
            ]}>
            {children}
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
      <ToastLayer />
    </Modal>
  );
}
export function Choice({
  value,
  items,
  onChange,
  label,
  disabled,
}: {
  value: string;
  items: Record<string, string>;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}：${items[value] || value}`}
        accessibilityState={{disabled: !!disabled, expanded: open}}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={({pressed}) => [
          s.chip,
          {
            borderRadius: 16,
            paddingHorizontal: 12,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: 0,
            opacity: disabled ? 0.5 : 1,
            backgroundColor: pressed ? c.soft : c.paper,
          },
        ]}>
        <Text style={s.label}>{label}</Text>
        <View style={[s.row, {gap: 8}]}>
          <Text
            numberOfLines={2}
            style={[s.body, {fontWeight: '600', flex: 1}]}>
            {items[value] || '请选择'}
          </Text>
          <View
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 10,
              height: 10,
              marginRight: 3,
              marginBottom: 5,
              borderRightWidth: 1.5,
              borderBottomWidth: 1.5,
              borderColor: c.muted,
              transform: [{rotate: '45deg'}],
            }}
          />
        </View>
      </Pressable>
      <Sheet
        title={
          label === '从'
            ? '选择原文语言'
            : label === '到'
            ? '选择译文语言'
            : label
        }
        visible={open}
        close={() => setOpen(false)}>
        {Object.entries(items).map(([key, name]) => (
          <Pressable
            key={key}
            accessibilityRole="radio"
            accessibilityState={{checked: value === key}}
            style={({pressed}) => [
              s.card,
              s.spread,
              {
                padding: 16,
                minHeight: 56,
                borderRadius: 14,
                borderColor: key === value ? c.green : c.line,
                backgroundColor: key === value || pressed ? c.soft : c.paper,
              },
            ]}
            onPress={() => {
              onChange(key);
              setOpen(false);
            }}>
            <Text style={[s.body, {flex: 1}]}>{name}</Text>
            {key === value && <Text style={{color: c.green}}>✓</Text>}
          </Pressable>
        ))}
      </Sheet>
    </>
  );
}
export function LanguagePair({
  source,
  target,
  setSource,
  setTarget,
  auto = false,
  disabled = false,
  supported,
}: {
  source: string;
  target: string;
  setSource: (v: string) => void;
  setTarget: (v: string) => void;
  auto?: boolean;
  disabled?: boolean;
  supported?: string[];
}) {
  const src = Object.fromEntries(
    Object.entries(languages).filter(([key]) =>
      key === 'auto' ? auto : !supported || supported.includes(key),
    ),
  );
  const swapDisabled =
    disabled ||
    source === 'auto' ||
    (!!supported && !supported.includes(target));
  return (
    <View style={s.row}>
      <View style={{flex: 1, minWidth: 0}}>
        <Choice
          label="从"
          value={source}
          items={src}
          onChange={v => {
            setSource(v);
            if (v === target)
              setTarget(
                source === 'auto' ? (v === 'zh' ? 'en' : 'zh') : source,
              );
          }}
          disabled={disabled}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="交换语言"
        accessibilityState={{disabled: swapDisabled}}
        accessibilityHint={
          source === 'auto' ? '选择具体原文语言后可交换' : undefined
        }
        disabled={swapDisabled}
        onPress={() => {
          setSource(target);
          setTarget(source);
        }}
        style={({pressed}) => ({
          width: 40,
          height: 44,
          borderRadius: 24,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: swapDisabled ? 0.3 : 1,
          backgroundColor: pressed ? c.soft : 'transparent',
        })}>
        <Text style={{color: c.green, fontSize: 23}}>⇄</Text>
      </Pressable>
      <View style={{flex: 1, minWidth: 0}}>
        <Choice
          label="到"
          value={target}
          items={Object.fromEntries(
            Object.entries(languages).filter(
              ([key]) => key !== 'auto' && key !== source,
            ),
          )}
          onChange={setTarget}
          disabled={disabled}
        />
      </View>
    </View>
  );
}
export function Empty({title, text}: {title: string; text: string}) {
  return (
    <View style={[s.card, {paddingVertical: 40, alignItems: 'center'}]}>
      <Text style={s.heading}>{title}</Text>
      <Text style={[s.muted, {textAlign: 'center'}]}>{text}</Text>
    </View>
  );
}
export function ErrorNotice({message}: {message?: string}) {
  return message ? (
    <View
      accessibilityRole="alert"
      style={{padding: 14, borderRadius: 14, backgroundColor: '#F5E7E3'}}>
      <Text selectable style={{color: c.danger, fontSize: 14, lineHeight: 22}}>
        {message}
      </Text>
    </View>
  ) : null;
}
const Feedback = createContext({show: (_message: string) => {}, message: ''});
export const useToast = () => useContext(Feedback).show;
// Native modals have a separate view hierarchy: render feedback in that layer too.
export function ToastLayer() {
  const {message} = useContext(Feedback);
  const insets = useSafeAreaInsets();
  return message ? (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute',
        top: insets.top + 12,
        left: 20,
        right: 20,
        alignItems: 'center',
        zIndex: 100,
      }}>
      <Text
        style={{
          paddingHorizontal: 18,
          paddingVertical: 14,
          maxWidth: 600,
          borderRadius: 16,
          color: '#FFF',
          backgroundColor: c.ink,
          fontSize: 14,
          lineHeight: 22,
          elevation: 6,
        }}>
        {message}
      </Text>
    </View>
  ) : null;
}
export function FeedbackProvider({children}: {children: React.ReactNode}) {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = useCallback((text: string) => {
    const current = ++sequence.current;
    setMessage(text);
    if (timer.current) clearTimeout(timer.current);
    const duration = Math.min(10000, Math.max(3500, text.length * 120));
    timer.current = setTimeout(() => setMessage(''), duration);
    // Android's accessibility timeout respects the user's extra reading time.
    void AccessibilityInfo.getRecommendedTimeoutMillis(duration)
      .then(timeout => {
        if (sequence.current !== current) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setMessage(''), timeout);
      })
      .catch(() => {});
  }, []);
  return (
    <Feedback.Provider value={{show, message}}>
      {children}
      <ToastLayer />
    </Feedback.Provider>
  );
}
