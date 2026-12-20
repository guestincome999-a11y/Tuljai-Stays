import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { PaperProvider } from 'react-native-paper';

import { AuthProvider } from '../src/auth/auth-context';
import { AppErrorBoundary } from '../src/components/AppErrorBoundary';
import { OfflineBanner } from '../src/components/OfflineBanner';
import { StartupSplash } from '../src/components/StartupSplash';
import { ConnectivityProvider } from '../src/connectivity/connectivity-context';
import { useDoubleBackToExit } from '../src/hooks/useDoubleBackToExit';
import { NotificationSync } from '../src/notifications/NotificationSync';
import { PilgrimPushNotifications } from '../src/notifications/PilgrimPushNotifications';
import { PilgrimAppProvider } from '../src/pilgrim-ui/PilgrimAppProvider';
import { RealtimeProvider } from '../src/realtime/realtime-provider';
import { usePaymentConfiguration } from '../src/settings/usePaymentConfiguration';
import { pilgrimLightTheme } from '../src/theme/pilgrim-theme';
import { PilgrimFontSwitcher } from '../src/theme/PilgrimFontSwitcher';
import { PilgrimAppUpdates } from '../src/updates/PilgrimAppUpdates';

import '../global.css';

export default function RootLayout() {
  usePaymentConfiguration();
  const theme = pilgrimLightTheme;

  useDoubleBackToExit();

  return (
    <PaperProvider theme={theme}>
      <AppErrorBoundary>
        <ConnectivityProvider>
          <AuthProvider>
            <StartupSplash>
              <RealtimeProvider>
                <PilgrimAppProvider>
                  <PilgrimFontSwitcher>
                    <PilgrimPushNotifications />
                    <NotificationSync />
                    <StatusBar style="dark" />
                    <OfflineBanner />
                    <Stack
                      screenOptions={{
                        contentStyle: { backgroundColor: theme.colors.background },
                        headerShown: false,
                      }}
                    >
                      <Stack.Screen name="index" />
                      <Stack.Screen name="(auth)" />
                      <Stack.Screen name="(app)" />
                      <Stack.Screen name="auth/google" />
                    </Stack>
                    <PilgrimAppUpdates />
                  </PilgrimFontSwitcher>
                </PilgrimAppProvider>
              </RealtimeProvider>
            </StartupSplash>
          </AuthProvider>
        </ConnectivityProvider>
      </AppErrorBoundary>
    </PaperProvider>
  );
}
