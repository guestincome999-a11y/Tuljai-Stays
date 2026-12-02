import { useFocusEffect, usePathname, useRouter, useSegments } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, BackHandler, Platform, ToastAndroid } from 'react-native';

const EXIT_WINDOW_MS = 2000;

/** Install only on Home; native navigation owns every other screen and modal. */
export function useDoubleBackToExit(message = 'Press back again to exit', homePath = '/home') {
  const pathname = usePathname();
  const lastBackPressRef = useRef(0);
  useFocusEffect(
    useCallback(() => {
      lastBackPressRef.current = 0;
      if (Platform.OS !== 'android' || pathname !== homePath) return undefined;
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
    }, [homePath, message, pathname]),
  );
}

/** Runs only if nested navigation did not handle Back and has no history. */
export function useBackToHomeFallback() {
  const pathname = usePathname();
  const segments = useSegments();
  const router = useRouter();
  const inPrimaryApp = segments.some((segment) => segment === '(app)');
  const inAlternateApp =
    segments.some((segment) => segment === '(tabs)') ||
    (!inPrimaryApp &&
      ['lodge', 'book', 'booking', 'notifications', 'announcements', 'legal'].includes(
        segments[0] ?? '',
      ));
  const inApp = inPrimaryApp || inAlternateApp;
  const homePath = inAlternateApp ? '/' : '/home';
  const homeHref = inAlternateApp ? '/(tabs)' : '/(app)/home';
  useEffect(() => {
    if (Platform.OS !== 'android' || !inApp || pathname === homePath) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) return false;
      router.replace(homeHref);
      return true;
    });
    return () => subscription.remove();
  }, [homeHref, homePath, inApp, pathname, router]);
}
