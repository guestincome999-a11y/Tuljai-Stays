import { useFocusEffect, usePathname, useRouter, useSegments } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, BackHandler, Platform, ToastAndroid } from 'react-native';

const EXIT_WINDOW_MS = 2000;

/** Install only on Home; native navigation owns every other screen and modal. */
export function useDoubleBackToExit(message = 'Press back again to exit') {
  const pathname = usePathname();
  const lastBackPressRef = useRef(0);
  useFocusEffect(
    useCallback(() => {
      lastBackPressRef.current = 0;
      if (Platform.OS !== 'android' || pathname !== '/dashboard') return undefined;
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        const now = Date.now();
        if (lastBackPressRef.current > 0 && now - lastBackPressRef.current < EXIT_WINDOW_MS) {
          lastBackPressRef.current = 0;
          BackHandler.exitApp();
          return true;
        }
        lastBackPressRef.current = now;
        ToastAndroid.show(message, ToastAndroid.SHORT);
        return true;
      });
      const foreground = AppState.addEventListener('change', () => {
        lastBackPressRef.current = 0;
      });
      return () => {
        lastBackPressRef.current = 0;
        subscription.remove();
        foreground.remove();
      };
    }, [message, pathname]),
  );
}

/** Runs only if nested navigation did not handle Back and has no history. */
export function useBackToHomeFallback() {
  const pathname = usePathname();
  const segments = useSegments();
  const router = useRouter();
  const inApp = segments.some((segment) => segment === '(app)');
  useEffect(() => {
    if (Platform.OS !== 'android' || !inApp || pathname === '/dashboard') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) return false;
      router.replace('/(app)/dashboard');
      return true;
    });
    return () => subscription.remove();
  }, [inApp, pathname, router]);
}
