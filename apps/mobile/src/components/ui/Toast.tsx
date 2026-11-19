import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/src/theme';
import { Text } from './Text';
import { useKeyboardHeight } from './useKeyboardHeight';

type Tone = 'default' | 'danger' | 'success';
type ToastApi = { show: (message: string, opts?: { tone?: Tone }) => void };

const ToastContext = createContext<ToastApi>({ show: () => {} });

/** `const toast = useToast(); toast.show("Found 3 new ones.")`. Bottom, 2.5 s, one at a time. */
export function useToast(): ToastApi {
  return useContext(ToastContext);
}

const DURATION = 2500;

export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const [current, setCurrent] = useState<{ message: string; tone: Tone; key: number } | null>(null);
  const opacity = useState(() => new Animated.Value(0))[0];
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback(
    (message: string, opts?: { tone?: Tone }) => {
      if (timer.current) clearTimeout(timer.current);
      setCurrent({ message, tone: opts?.tone ?? 'default', key: Date.now() });
      AccessibilityInfo.announceForAccessibility(message);
      Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }).start();
      timer.current = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }).start(() => setCurrent(null));
      }, DURATION);
    },
    [opacity],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const api = useMemo(() => ({ show }), [show]);
  const color = current?.tone === 'danger' ? t.colors.danger : current?.tone === 'success' ? t.colors.success : t.colors.text;

  return (
    <ToastContext.Provider value={api}>
      {children}
      {current ? (
        <View pointerEvents="none" style={[styles.host, { bottom: keyboard > 0 ? keyboard + 12 : insets.bottom + 64 }]}>
          <Animated.View
            key={current.key}
            accessibilityLiveRegion="polite"
            style={[
              styles.toast,
              {
                opacity,
                backgroundColor: t.colors.surface,
                borderColor: t.colors.border,
                borderRadius: t.radii.md,
                shadowColor: '#000',
              },
            ]}
          >
            <Text variant="subhead" color={color} style={styles.text}>
              {current.message}
            </Text>
          </Animated.View>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  toast: {
    maxWidth: 520,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  text: { textAlign: 'center' },
});
