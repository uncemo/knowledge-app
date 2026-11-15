import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';

/** iOS: the downloaded PDF in a WebView (WKWebView shows PDFs natively). */
export function PdfView({ uri }: { uri: string }) {
  const dir = uri.slice(0, uri.lastIndexOf('/') + 1);
  return (
    <View style={styles.fill}>
      <WebView
        source={{ uri }}
        originWhitelist={['*']}
        allowFileAccess
        allowingReadAccessToURL={dir}
        style={styles.web}
        containerStyle={styles.fill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  web: { flex: 1, backgroundColor: '#000' },
});
