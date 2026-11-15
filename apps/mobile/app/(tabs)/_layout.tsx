import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router';
import { StyleSheet, type ColorValue } from 'react-native';
import { usePendingCount } from '@/src/api/hooks';
import { useTheme, type IconName } from '@/src/theme';

function tabIcon(inactive: IconName, active: IconName) {
  function TabIcon({ color, focused, size }: { color: ColorValue; focused: boolean; size: number }) {
    return <Ionicons name={focused ? active : inactive} size={size} color={color as string} />;
  }
  return TabIcon;
}

/** "99+" above 99, hidden at 0. */
function usePendingBadge(): string | undefined {
  const n = usePendingCount();
  if (n <= 0) return undefined;
  return n > 99 ? '99+' : String(n);
}

/** The five tabs (DESIGN.md 2). */
export default function TabsLayout() {
  const t = useTheme();
  const badge = usePendingBadge();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.colors.accent,
        tabBarInactiveTintColor: t.colors.textMuted,
        tabBarStyle: {
          backgroundColor: t.colors.surface,
          borderTopColor: t.colors.border,
          borderTopWidth: StyleSheet.hairlineWidth,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '500' },
        tabBarBadgeStyle: { backgroundColor: t.colors.accent, color: t.colors.onAccent, fontSize: 11 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home', tabBarIcon: tabIcon('home-outline', 'home') }} />
      <Tabs.Screen name="browse" options={{ title: 'Browse', tabBarIcon: tabIcon('search-outline', 'search') }} />
      <Tabs.Screen
        name="ask"
        options={{ title: 'Ask', tabBarIcon: tabIcon('chatbubble-ellipses-outline', 'chatbubble-ellipses') }}
      />
      <Tabs.Screen name="map" options={{ title: 'Map', tabBarIcon: tabIcon('git-network-outline', 'git-network') }} />
      <Tabs.Screen
        name="suggestions"
        options={{
          title: 'Suggestions',
          tabBarIcon: tabIcon('sparkles-outline', 'sparkles'),
          tabBarBadge: badge,
          tabBarAccessibilityLabel: badge ? `Suggestions, ${badge} waiting` : 'Suggestions',
        }}
      />
    </Tabs>
  );
}
