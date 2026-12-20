import type { PaymentConfiguration } from '@tuljai/types';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { apiClient } from '../api/client';

let configuration: PaymentConfiguration | null = null;
let pending: Promise<PaymentConfiguration> | null = null;
let consumers = 0;
let stopRefreshing: (() => void) | null = null;
const listeners = new Set<() => void>();
export function refreshPaymentConfiguration(): Promise<PaymentConfiguration> {
  if (pending) return pending;
  pending = apiClient
    .get<PaymentConfiguration>('/settings/payment-configuration')
    .then((next) => {
      if (next.configurationVersion !== configuration?.configurationVersion) {
        configuration = next;
        listeners.forEach((listener) => listener());
      }
      return next;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
export function usePaymentConfiguration() {
  const config = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => configuration,
  );
  useEffect(() => {
    const refresh = () => {
      void refreshPaymentConfiguration().catch(() => undefined);
    };
    refresh();
    if (consumers++ === 0) {
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') refresh();
      });
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') refresh();
      }, 30_000);
      stopRefreshing = () => {
        subscription.remove();
        clearInterval(timer);
      };
    }
    return () => {
      if (--consumers === 0) {
        stopRefreshing?.();
        stopRefreshing = null;
      }
    };
  }, []);
  return config;
}
