import { useEffect } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';

import { refreshWatched } from '@/lib/notify';
import { jobRoute } from '@/lib/watchedJobs';

function open(response: Notifications.NotificationResponse | null) {
  const route = jobRoute(response?.notification.request.content.data);
  if (!route) return;
  Notifications.clearLastNotificationResponse();
  router.push(route);
}

/** Opens the chapter of a tapped notification. */
export function NotificationHandler() {
  useEffect(() => {
    open(Notifications.getLastNotificationResponse());
    refreshWatched();
    const tapped = Notifications.addNotificationResponseReceivedListener(open);
    const state = AppState.addEventListener('change', (s) => {
      if (s === 'active') refreshWatched();
    });
    return () => {
      tapped.remove();
      state.remove();
    };
  }, []);
  return null;
}
