import { useEffect, useState } from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageContentFit, type ImageStyle } from 'expo-image';
import { authImageSource, fetchFileObjectUrl } from '@/src/api/client';
import { useSession } from '@/src/storage/session';
import { useTheme } from '@/src/theme';
import { Icon } from './Icon';

export type AuthImageProps = {
  /** The entry that holds the file (a photo's file_entry_id, or a photo entry's id). */
  entryId: string;
  style?: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  accessibilityLabel?: string;
  testID?: string;
};

/**
 * An entry's image, loaded with the token (DESIGN.md rule 24: no bare file URLs).
 * Native: expo-image with the Authorization header, cached on disk. Web: fetch -> blob URL.
 */
export function AuthImage({ entryId, style, contentFit = 'cover', accessibilityLabel, testID }: AuthImageProps) {
  const t = useTheme();
  const { token, server } = useSession();
  // Keyed by entry, so a new entryId starts clean without resetting state in an effect.
  const [web, setWeb] = useState<{ id: string; uri: string } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // Keyed by token too: a renewed sign-in tries a photo that failed with the old one again.
  const failed = failedFor === `${entryId}|${token}`;
  const webUri = web?.id === entryId ? web.uri : null;
  const setFailed = (v: boolean) => setFailedFor(v ? `${entryId}|${token}` : null);

  useEffect(() => {
    if (Platform.OS !== 'web' || !token) return;
    let alive = true;
    let url: string | null = null;
    const controller = new AbortController();
    fetchFileObjectUrl(entryId, controller.signal)
      .then((u) => {
        url = u;
        if (alive) setWeb({ id: entryId, uri: u });
        else URL.revokeObjectURL(u);
      })
      .catch(() => {
        if (alive) setFailedFor(entryId);
      });
    return () => {
      alive = false;
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [entryId, token, server]);

  const placeholder = (
    <View style={[{ backgroundColor: t.colors.surfaceAlt, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }, style as StyleProp<ViewStyle>]}>
      {failed ? <Icon name="image-outline" size={20} color={t.colors.textFaint} /> : null}
    </View>
  );

  if (Platform.OS === 'web') {
    if (!webUri) return placeholder;
    return (
      <Image
        source={{ uri: webUri }}
        style={[{ backgroundColor: t.colors.surfaceAlt }, style]}
        contentFit={contentFit}
        accessibilityLabel={accessibilityLabel}
        accessible={!!accessibilityLabel}
        testID={testID}
      />
    );
  }
  if (!token || failed) return placeholder;
  return (
    <Image
      source={authImageSource(entryId)}
      style={[{ backgroundColor: t.colors.surfaceAlt }, style]}
      contentFit={contentFit}
      cachePolicy="memory-disk"
      recyclingKey={entryId}
      transition={150}
      onError={() => setFailed(true)}
      accessibilityLabel={accessibilityLabel}
      accessible={!!accessibilityLabel}
      testID={testID}
    />
  );
}
