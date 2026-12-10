import type { ComponentType, Ref } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';

/**
 * Deklarasi kelas WebView di react-native-webview 14 tidak cocok dengan tipe React 19 / RN 0.88
 * (props terbaca `never`), padahal runtime-nya normal. Wrapper ini memberi tipe eksplisit untuk
 * prop yang dipakai app, supaya tetap dicek compiler.
 */
export interface WebViewCompatProps {
  ref?: Ref<WebView>;
  source: { uri: string };
  style?: StyleProp<ViewStyle>;
  onMessage?: (event: WebViewMessageEvent) => void;
  onNavigationStateChange?: (event: WebViewNavigation) => void;
  setSupportMultipleWindows?: boolean;
  allowsBackForwardNavigationGestures?: boolean;
  sharedCookiesEnabled?: boolean;
  thirdPartyCookiesEnabled?: boolean;
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  mediaPlaybackRequiresUserAction?: boolean;
  pullToRefreshEnabled?: boolean;
}

export const WebViewCompat = WebView as unknown as ComponentType<WebViewCompatProps>;
export type { WebView, WebViewMessageEvent, WebViewNavigation };
