import { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Body, Button, Card, ErrorText, ProgressBar, Toggle, useColors } from '@/components/ui';
import { WebViewCompat, type WebView, type WebViewMessageEvent, type WebViewNavigation } from '@/components/WebViewCompat';
import { api, authHeaders, createJob, pageImageUrl } from '@/lib/api';
import {
  extFromMime,
  looksLikeSlicedWebtoon,
  runFetch,
  runReplace,
  runRestore,
  runScan,
  type PageMessage,
  type ScannedImage,
} from '@/lib/browserScript';
import { isConfigured, useSettings } from '@/lib/settings';
import type { Job, UploadFile } from '@/lib/types';

type Phase =
  | { kind: 'idle' }
  | { kind: 'scanning'; step: number }
  | { kind: 'found'; images: ScannedImage[]; pageUrl: string; title: string; userAgent: string }
  | { kind: 'downloading'; done: number; total: number }
  | { kind: 'uploading'; progress: number }
  | { kind: 'translating'; job: Job }
  | { kind: 'ready'; job: Job }
  | { kind: 'replacing'; done: number; total: number }
  | { kind: 'replaced'; job: Job };

const HOME = 'https://www.google.com';

function normalizeUrl(input: string): string {
  const t = input.trim();
  if (!t) return HOME;
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

export default function BrowserScreen() {
  if (Platform.OS === 'web') {
    return (
      <View style={{ flex: 1, padding: 16, justifyContent: 'center' }}>
        <Body muted>Browser in-app hanya tersedia di aplikasi Android/iOS.</Body>
      </View>
    );
  }
  return <NativeBrowser />;
}

function NativeBrowser() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ url?: string }>();
  const { settings } = useSettings();
  const webRef = useRef<WebView>(null);
  const [url, setUrl] = useState(params.url ? normalizeUrl(params.url) : HOME);
  const [address, setAddress] = useState(url);
  const [nav, setNav] = useState<WebViewNavigation | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [stitch, setStitch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingFetch = useRef(new Map<number, (r: { dataUrl?: string; error?: string }) => void>());
  const cancelled = useRef(false);

  useEffect(() => {
    if (params.url) {
      const u = normalizeUrl(params.url);
      setUrl(u);
      setAddress(u);
    }
  }, [params.url]);

  const inject = (js: string) => webRef.current?.injectJavaScript(js);

  const fetchInPage = (i: number) =>
    new Promise<{ dataUrl?: string; error?: string }>((resolve) => {
      pendingFetch.current.set(i, resolve);
      inject(runFetch(i));
      setTimeout(() => {
        if (pendingFetch.current.delete(i)) resolve({ error: 'timeout' });
      }, 30000);
    });

  const onMessage = (event: WebViewMessageEvent) => {
    let msg: PageMessage;
    try {
      msg = JSON.parse(event.nativeEvent.data) as PageMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'scan-progress':
        setPhase({ kind: 'scanning', step: msg.step });
        break;
      case 'scan':
        if (msg.images.length === 0) {
          setError('Tidak ada gambar chapter yang ditemukan di halaman ini.');
          setPhase({ kind: 'idle' });
        } else {
          setStitch(looksLikeSlicedWebtoon(msg.images));
          setPhase({ kind: 'found', images: msg.images, pageUrl: msg.pageUrl, title: msg.title, userAgent: msg.userAgent });
        }
        break;
      case 'fetched': {
        const resolve = pendingFetch.current.get(msg.i);
        pendingFetch.current.delete(msg.i);
        resolve?.(msg);
        break;
      }
      case 'replaced':
        break;
      case 'error':
        setError(msg.message);
        setPhase({ kind: 'idle' });
        break;
    }
  };

  const scan = () => {
    setError(null);
    cancelled.current = false;
    setPhase({ kind: 'scanning', step: 0 });
    inject(runScan());
  };

  /** Simpan satu gambar ke cache: unduh native dengan Referer; kalau ditolak, ambil lewat halaman. */
  const saveImage = async (img: ScannedImage, dir: Directory, pageUrl: string, userAgent: string): Promise<UploadFile> => {
    const base = `${String(img.i + 1).padStart(4, '0')}`;
    if (/^https?:/i.test(img.src)) {
      try {
        const target = new File(dir, `${base}.${extFromMime(undefined, img.src)}`);
        const file = await File.downloadFileAsync(img.src, target, {
          headers: { Referer: pageUrl, 'User-Agent': userAgent, Accept: 'image/avif,image/webp,image/*,*/*;q=0.8' },
          idempotent: true,
        });
        const type = file.type || 'image/jpeg';
        if (type.startsWith('image/')) return { uri: file.uri, name: target.name, type };
        file.delete();
      } catch {
        // lanjut ke cara kedua
      }
    }
    const res = await fetchInPage(img.i);
    if (!res.dataUrl) throw new Error(`Gambar ${img.i + 1} gagal diambil (${res.error ?? 'tidak diketahui'})`);
    const [meta, b64] = res.dataUrl.split(',', 2);
    const mime = meta.match(/data:([^;]+)/)?.[1] ?? 'image/png';
    const target = new File(dir, `${base}.${extFromMime(mime, '')}`);
    target.write(b64, { encoding: 'base64' });
    return { uri: target.uri, name: target.name, type: mime };
  };

  const translate = async () => {
    if (phase.kind !== 'found') return;
    const { images, pageUrl, title, userAgent } = phase;
    setError(null);
    try {
      const dir = new Directory(Paths.cache, 'browser', String(Date.now()));
      dir.create({ intermediates: true });
      const files: UploadFile[] = [];
      for (const img of images) {
        if (cancelled.current) return;
        setPhase({ kind: 'downloading', done: files.length, total: images.length });
        files.push(await saveImage(img, dir, pageUrl, userAgent));
      }
      setPhase({ kind: 'uploading', progress: 0 });
      const job = await createJob(
        settings,
        {
          files,
          source_lang: settings.sourceLang,
          honorifics: settings.honorifics,
          translate_sfx: settings.translateSfx,
          font: settings.font || undefined,
          model: settings.model || undefined,
          name: title.slice(0, 120) || undefined,
          source: 'browser',
          source_url: pageUrl,
          stitch,
        },
        (p) => setPhase({ kind: 'uploading', progress: p }),
      );
      dir.delete();
      setPhase({ kind: 'translating', job });
    } catch (e) {
      setError((e as Error).message);
      setPhase({ kind: 'idle' });
    }
  };

  // Pantau job sampai selesai.
  const jobId = phase.kind === 'translating' ? phase.job.id : null;
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    const tick = async () => {
      try {
        const job = await api.job(settings, jobId);
        if (stop) return;
        if (job.status === 'done' || job.status === 'failed') setPhase({ kind: 'ready', job });
        else {
          setPhase({ kind: 'translating', job });
          setTimeout(tick, 2500);
        }
      } catch (e) {
        if (!stop) setTimeout(tick, 4000);
        setError((e as Error).message);
      }
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [jobId, settings]);

  const replaceInPage = useCallback(
    async (job: Job, scannedCount: number) => {
      const pages = job.pages ?? [];
      const mode = pages.length === scannedCount && !job.pages?.some((p) => p.name.startsWith('strip-')) ? 'swap' : 'insert';
      const dir = new Directory(Paths.cache, 'browser-result', job.id);
      dir.create({ intermediates: true, idempotent: true });
      try {
        for (let k = 0; k < pages.length; k++) {
          setPhase({ kind: 'replacing', done: k, total: pages.length });
          const p = pages[k];
          if (p.status !== 'done') continue;
          const file = await File.downloadFileAsync(
            pageImageUrl(settings, job.id, p.index, p.version),
            new File(dir, `${p.index}.png`),
            { headers: authHeaders(settings), idempotent: true },
          );
          const b64 = await file.base64();
          inject(runReplace(mode, k, `data:image/png;base64,${b64}`, pages.length));
        }
        setPhase({ kind: 'replaced', job });
      } catch (e) {
        setError((e as Error).message);
        setPhase({ kind: 'ready', job });
      } finally {
        dir.delete();
      }
    },
    [settings],
  );

  const [scannedCount, setScannedCount] = useState(0);
  useEffect(() => {
    if (phase.kind === 'found') setScannedCount(phase.images.length);
  }, [phase]);

  const reset = () => {
    cancelled.current = true;
    setPhase({ kind: 'idle' });
    setError(null);
  };

  const configured = isConfigured(settings);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.bar, { paddingTop: insets.top + 6, backgroundColor: c.card, borderColor: c.border }]}>
        <Pressable onPress={() => webRef.current?.goBack()} disabled={!nav?.canGoBack} style={styles.navBtn}>
          <Text style={{ color: nav?.canGoBack ? c.text : c.muted, fontSize: 20 }}>‹</Text>
        </Pressable>
        <TextInput
          value={address}
          onChangeText={setAddress}
          onSubmitEditing={() => {
            const u = normalizeUrl(address);
            setUrl(u);
            setAddress(u);
            reset();
          }}
          selectTextOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          placeholder="Alamat situs atau kata kunci"
          placeholderTextColor={c.muted}
          style={[styles.address, { color: c.text, backgroundColor: c.bg, borderColor: c.border }]}
        />
        <Pressable onPress={() => webRef.current?.reload()} style={styles.navBtn}>
          <Text style={{ color: c.text, fontSize: 18 }}>↻</Text>
        </Pressable>
      </View>

      <WebViewCompat
        ref={webRef}
        source={{ uri: url }}
        style={{ flex: 1 }}
        onMessage={onMessage}
        onNavigationStateChange={(n: WebViewNavigation) => {
          // Pindah halaman: hasil scan / gambar yang diganti tidak berlaku lagi.
          if (n.loading && n.url !== nav?.url) {
            setPhase((p) => (p.kind === 'found' || p.kind === 'replaced' || p.kind === 'scanning' ? { kind: 'idle' } : p));
          }
          setNav(n);
          if (!n.loading) setAddress(n.url);
        }}
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        mediaPlaybackRequiresUserAction
        pullToRefreshEnabled
      />

      <View style={[styles.panel, { paddingBottom: 10, backgroundColor: c.card, borderColor: c.border }]}>
        <ErrorText>{error}</ErrorText>
        {!configured ? (
          <Button title="Atur server dulu" kind="secondary" onPress={() => router.navigate('/settings')} />
        ) : phase.kind === 'idle' ? (
          <Button title="Terjemahkan chapter di halaman ini" onPress={scan} />
        ) : phase.kind === 'scanning' ? (
          <Body muted>Menggulir halaman & mengumpulkan gambar… ({phase.step})</Body>
        ) : phase.kind === 'found' ? (
          <Card style={{ padding: 10 }}>
            <Body>
              {phase.images.length} gambar ditemukan
              {phase.images.length ? ` (${phase.images[0].w}×${phase.images[0].h} …)` : ''}.
            </Body>
            <Toggle
              label="Webtoon terpotong: sambung dulu"
              hint="Menghindari balon yang terbelah antar potongan"
              value={stitch}
              onChange={setStitch}
            />
            <View style={styles.row}>
              <Button title="Batal" kind="secondary" onPress={reset} style={{ flex: 1 }} />
              <Button title="Terjemahkan" onPress={translate} style={{ flex: 2 }} />
            </View>
          </Card>
        ) : phase.kind === 'downloading' ? (
          <View style={{ gap: 6 }}>
            <Body muted>
              Mengambil gambar {phase.done + 1}/{phase.total}…
            </Body>
            <ProgressBar value={phase.done / phase.total} />
            <Button title="Batal" kind="secondary" small onPress={reset} />
          </View>
        ) : phase.kind === 'uploading' ? (
          <View style={{ gap: 6 }}>
            <Body muted>Mengunggah ke server… {Math.round(phase.progress * 100)}%</Body>
            <ProgressBar value={phase.progress} />
          </View>
        ) : phase.kind === 'translating' ? (
          <View style={{ gap: 6 }}>
            <Body muted>
              Menerjemahkan {phase.job.done_pages + phase.job.failed_pages}/{phase.job.total_pages} halaman…
            </Body>
            <ProgressBar value={phase.job.progress} />
            <Button
              title="Lihat progres"
              kind="secondary"
              small
              onPress={() => router.push({ pathname: '/job/[id]', params: { id: phase.job.id } })}
            />
          </View>
        ) : phase.kind === 'replacing' ? (
          <View style={{ gap: 6 }}>
            <Body muted>
              Mengganti gambar di halaman {phase.done + 1}/{phase.total}…
            </Body>
            <ProgressBar value={phase.done / phase.total} />
          </View>
        ) : (
          <View style={styles.row}>
            {phase.kind === 'ready' ? (
              <Button title="Tampilkan di halaman" onPress={() => replaceInPage(phase.job, scannedCount)} style={{ flex: 1 }} />
            ) : (
              <Button
                title="Kembalikan asli"
                kind="secondary"
                onPress={() => {
                  inject(runRestore());
                  setPhase({ kind: 'ready', job: phase.job });
                }}
                style={{ flex: 1 }}
              />
            )}
            <Button
              title="Buka di reader"
              kind="secondary"
              onPress={() => router.push({ pathname: '/reader/[id]', params: { id: phase.job.id } })}
              style={{ flex: 1 }}
            />
          </View>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  navBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  address: { flex: 1, borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 7, fontSize: 14 },
  panel: { padding: 10, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', gap: 8 },
});
