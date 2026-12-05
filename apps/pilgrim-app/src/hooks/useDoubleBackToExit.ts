import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { BackHandler, Platform, ToastAndroid } from 'react-native';

const EXIT_WINDOW_MS = 2000;

/**
 * Android hardware back button: goes to the previous screen when there is one.
 * Only on the first screen (nothing to go back to) the first press shows a
 * toast and a second press within EXIT_WINDOW_MS exits the app.
 *
 * No-op on iOS, which has no hardware back button.
 */
export function useDoubleBackToExit(message = 'Press back again to exit') {
  const lastBackPressRef = useRef(0);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return undefined;
    }

    const onBackPress = () => {
      if (router.canGoBack()) {
        router.back();
        return true;
      }

      const now = Date.now();

      if (now - lastBackPressRef.current < EXIT_WINDOW_MS) {
        BackHandler.exitApp();
        return true;
      }

      lastBackPressRef.current = now;
      ToastAndroid.show(message, ToastAndroid.SHORT);
      return true;
    };

    const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress);
    return () => subscription.remove();
  }, [message]);
}
