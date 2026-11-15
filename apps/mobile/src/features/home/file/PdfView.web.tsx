import { StyleSheet, View } from 'react-native';
import { Button } from '@/src/components/ui';

/** Web: the PDF (a blob URL fetched with the token) in an iframe, with "Open in a new tab". */
export function PdfView({ uri }: { uri: string }) {
  return (
    <View style={styles.fill}>
      <iframe src={uri} title="PDF" style={{ flex: 1, width: '100%', height: '100%', border: 'none', backgroundColor: '#000' }} />
      <View style={styles.bar}>
        <Button
          label="Open in a new tab"
          icon="open-outline"
          variant="secondary"
          size="sm"
          style={styles.center}
          onPress={() => {
            if (typeof window !== 'undefined') window.open(uri, '_blank', 'noopener,noreferrer');
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  bar: { alignItems: 'center', paddingVertical: 12 },
  center: { alignSelf: 'center' },
});
