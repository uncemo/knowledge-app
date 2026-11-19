import { useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Sharing from 'expo-sharing';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useEntry } from '@/src/api/hooks';
import { Button, Icon, IconButton, Text, useToast } from '@/src/components/ui';
import { ERROR_COPY, toAppError } from '@/src/lib/errors';
import { PdfView } from './PdfView';
import { useEntryFile } from './useEntryFile';
import { ZoomableImage } from './ZoomableImage';

const WHITE = '#FFFFFF';
const MUTED = 'rgba(255,255,255,0.7)';

/** A note's original photo or PDF, full screen on black (DESIGN.md 4.3). */
export function FileScreen() {
  const { entryId } = useLocalSearchParams<{ entryId: string }>();
  const toast = useToast();
  const entry = useEntry(entryId);
  const [attempt, setAttempt] = useState(0);
  const kind = entry.data?.kind;
  const fileName = !entry.data?.has_file ? null : kind === 'pdf' ? 'document.pdf' : kind === 'photo' ? 'photo.jpg' : null;
  const file = useEntryFile(entryId, fileName, attempt);

  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const retry = () => {
    void entry.refetch();
    setAttempt((n) => n + 1);
  };

  const share = async () => {
    if (file.status !== 'ready') return;
    try {
      if (!(await Sharing.isAvailableAsync())) {
        toast.show("Sharing isn't available here.");
        return;
      }
      await Sharing.shareAsync(file.uri, kind === 'pdf' ? { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' } : undefined);
    } catch {
      toast.show("Couldn't open the share sheet.");
    }
  };

  let body: React.ReactNode;
  if (entry.isPending) {
    body = <Loading />;
  } else if (entry.isError) {
    body = <Problem error={entry.error} onRetry={retry} />;
  } else if (!entry.data?.has_file) {
    body = <Message icon="document-outline" title="This file isn't there any more." />;
  } else if (!fileName) {
    body = <Message icon="document-outline" title="This note has no photo or PDF to show." />;
  } else if (file.status === 'loading') {
    body = <Loading />;
  } else if (file.status === 'error') {
    body = <Problem error={file.error} onRetry={retry} />;
  } else if (kind === 'pdf') {
    body = <PdfView uri={file.uri} />;
  } else {
    body = <ZoomableImage uri={file.uri} label={entry.data?.raw_text?.trim() || 'Photo'} />;
  }

  const title = kind === 'pdf' ? 'PDF' : kind === 'photo' ? 'Photo' : '';

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <StatusBar style="light" />
      <View style={styles.bar}>
        <IconButton icon="close" tone="onDark" accessibilityLabel="Close" onPress={close} />
        <Text variant="headline" color={WHITE} numberOfLines={1} style={styles.title} accessibilityRole="header">
          {title}
        </Text>
        {Platform.OS !== 'web' && file.status === 'ready' ? (
          <IconButton icon="share-outline" tone="onDark" accessibilityLabel="Share" onPress={() => void share()} />
        ) : (
          <View style={styles.placeholder} />
        )}
      </View>
      <View style={styles.body}>{body}</View>
    </SafeAreaView>
  );
}

function Loading() {
  return (
    <View style={styles.center} accessibilityLiveRegion="polite">
      <ActivityIndicator color={WHITE} />
      <Text variant="subhead" color={MUTED}>
        Loading...
      </Text>
    </View>
  );
}

function Message({ icon, title, body, action }: { icon: 'document-outline' | 'cloud-offline-outline' | 'alert-circle-outline'; title: string; body?: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={styles.center}>
      <Icon name={icon} size={36} color={MUTED} />
      <Text variant="headline" color={WHITE} style={styles.centerText}>
        {title}
      </Text>
      {body ? (
        <Text variant="subhead" color={MUTED} style={styles.centerText}>
          {body}
        </Text>
      ) : null}
      {action ? <Button label={action.label} variant="secondary" onPress={action.onPress} style={styles.action} /> : null}
    </View>
  );
}

function Problem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const e = toAppError(error);
  if (e.kind === 'notFound') return <Message icon="document-outline" title="This file isn't there any more." />;
  if (e.kind === 'notSetUp' || e.kind === 'aiOff') return <Message icon="alert-circle-outline" title={ERROR_COPY.storageOff.title} />;
  if (e.kind === 'offline')
    return (
      <Message
        icon="cloud-offline-outline"
        title={ERROR_COPY.offline.title}
        body={ERROR_COPY.offline.body}
        action={{ label: 'Try again', onPress: onRetry }}
      />
    );
  if (e.kind === 'auth') return <Loading />;
  return (
    <Message
      icon="alert-circle-outline"
      title={ERROR_COPY.server.title}
      body={ERROR_COPY.server.body}
      action={{ label: 'Try again', onPress: onRetry }}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, minHeight: 48 },
  title: { flex: 1, textAlign: 'center' },
  placeholder: { width: 44, height: 44 },
  body: { flex: 1, overflow: 'hidden' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 32 },
  centerText: { textAlign: 'center' },
  action: { alignSelf: 'center', marginTop: 8 },
});
