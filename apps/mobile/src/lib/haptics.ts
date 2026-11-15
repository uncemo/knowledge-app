import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

/**
 * The only haptics the app uses (DESIGN.md 3, "Motion and haptics"). No-ops on web.
 * impactLight: Send, and any decision tap. success: the server confirmed an accept.
 * selection: segmented / filter changes.
 */
const native = Platform.OS === 'ios' || Platform.OS === 'android';

export const haptics = {
  impactLight: () => {
    if (native) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  },
  success: () => {
    if (native) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  },
  selection: () => {
    if (native) void Haptics.selectionAsync().catch(() => {});
  },
};
