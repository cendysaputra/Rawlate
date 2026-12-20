import type { ComponentType, Ref } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';
import type { ShouldStartLoadRequest, WebViewOpenWindowEvent } from 'react-native-webview/lib/WebViewTypes';

/** Scroll position reported by the WebView. */
export type WebViewScrollEvent = { nativeEvent: { contentOffset: { x: number; y: number } } };

/** Typed WebView wrapper. */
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
  injectedJavaScriptBeforeContentLoaded?: string;
  injectedJavaScript?: string;
  onScroll?: (event: WebViewScrollEvent) => void;
  /** Origins the WebView asks onShouldStartLoadWithRequest about; any other URL it opens in another app */
  originWhitelist?: string[];
  onShouldStartLoadWithRequest?: (event: ShouldStartLoadRequest) => boolean;
  onOpenWindow?: (event: WebViewOpenWindowEvent) => void;
}

export const WebViewCompat = WebView as unknown as ComponentType<WebViewCompatProps>;
export type { ShouldStartLoadRequest, WebView, WebViewMessageEvent, WebViewNavigation, WebViewOpenWindowEvent };
