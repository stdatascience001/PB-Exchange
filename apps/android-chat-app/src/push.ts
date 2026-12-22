import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { apiRequest } from './api/client';
import { useNotificationSettings } from './store/notifications';

// Push notifications (entry accepted / rejected, admin message). Needs a real phone and the EAS
// project id (app.json → extra.eas.projectId, written by `eas init`); without either the app
// works the same, it just isn't woken by notifications.

// A push that arrives while the app is open: sound as set in Profile → Notifications
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: useNotificationSettings.getState().settings.sound,
    shouldSetBadge: false,
  }),
});

export async function registerForPush(): Promise<void> {
  try {
    if (Platform.OS === 'web' || !Device.isDevice) return;
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'PB Chat',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      });
      // Sound OFF (Profile → Notifications): the server sends to this channel, which has no sound
      await Notifications.setNotificationChannelAsync('silent', {
        name: 'PB Chat (silent)',
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: null,
        enableVibrate: false,
      });
    }
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== 'granted') return;
    const projectId = (Constants.expoConfig?.extra as any)?.eas?.projectId || (Constants as any).easConfig?.projectId;
    if (!projectId) return;
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    if (token) await apiRequest('/chat-auth/push-token', { method: 'POST', body: { pushToken: token } });
  } catch {
    // no push on this device — the app keeps polling
  }
}
