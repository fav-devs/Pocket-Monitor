import { useEffect, useRef, useState } from 'react';
import { Text, View, type LayoutChangeEvent, type LayoutRectangle } from 'react-native';
import { useCamera } from '@/camera';
import { fonts } from '@/constants/theme';
import { usePictureEffects } from '@/state/assists';
import { SAMPLE_INTERVAL_MS, clearFrameSample, hasSampleDemand, publishFrameSample, useLatest } from './frameSample';
import { getLut, useEnsureLut, useLutVersion } from './lutLibrary';
import { demoExposureGain, demoSceneFor, pictureAspect, pictureRect, sameRect, type LivePictureProps } from './LivePicture.shared';
import { WebPictureRenderer } from './web/WebPictureRenderer';
import { isTauri } from '@/camera/desktop/tauri';
import { DesktopPictureHole } from './desktop/DesktopPictureHole';
import { registerCleanCapture } from './web/cleanCapture';
import { LutSplitPicture } from './LutSplit';
import { useLutSplit } from '@/state/lutSplit';
import { fitEdge } from '@/core/reference';
import { defaultPictureEffects } from '@modules/pocket-native/src/types';

export type { LivePictureProps } from './LivePicture.shared';

/**
 * Web picture. Inside the desktop app with the desktop session, the picture is native Vulkan
 * under the web view and this renders a transparent hole (`DesktopPictureHole`); everywhere
 * else (browser, demo scenes, playback preview) it is the WebGL2 demo renderer.
 */
export default function LivePicture(props: LivePictureProps) {
  if (props.source.kind === 'desktop' && isTauri()) return <DesktopPictureHole {...props} />;
  return <SplitWebLivePicture {...props} />;
}

/**
 * The LUT split in the browser (the live view's own picture only): a second renderer draws the
 * picture without the look over the ungraded side. The desktop app's shader does it natively.
 */
function SplitWebLivePicture(props: LivePictureProps) {
  const split = useLutSplit((s) => s.mode) !== 'off' && (props.context ?? 'live') === 'live' && props.publishSamples !== false;
  const derived = usePictureEffects(props.context ?? 'live');
  const effects = props.effects ?? derived;
  const [rect, setRect] = useState<LayoutRectangle | null>(null);
  const report = props.onPictureRect;
  if (!split) return <WebLivePicture {...props} />;
  return (
    <LutSplitPicture
      effects={effects}
      rect={rect ?? { x: 0, y: 0, width: 0, height: 0 }}
      render={(fx, main) =>
        main ? (
          <WebLivePicture
            {...props}
            effects={fx}
            onPictureRect={(r) => {
              setRect(r);
              report?.(r);
            }}
          />
        ) : (
          <WebLivePicture {...props} effects={fx} publishSamples={false} onPictureRect={undefined} />
        )
      }
    />
  );
}

/** WebGL2 demo camera + the monitor effects shader. */
function WebLivePicture({ source, resizeMode = 'fit', onPictureRect, effects: override, context = 'live', demoScene, publishSamples = true }: LivePictureProps) {
  const derived = usePictureEffects(context);
  const effects = override ?? derived;
  const exposure = useCamera((s) => s.exposure);
  const streamW = useCamera((s) => s.connection.streamWidth);
  const streamH = useCamera((s) => s.connection.streamHeight);
  const scene = demoSceneFor(source, demoScene);
  useEnsureLut(effects.lutId);
  useLutVersion();
  const lut = getLut(effects.lutId);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [failure, setFailure] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastRect = useRef<LayoutRectangle | null>(null);
  const rect = pictureRect(size, pictureAspect(effects, streamW, streamH), resizeMode);

  useEffect(() => {
    if (size.width <= 0 || sameRect(lastRect.current, rect)) return;
    lastRect.current = rect;
    onPictureRect?.(rect);
  });

  const live = useLatest({ scene, effects, gain: demoExposureGain(exposure), lut, context, publishSamples });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: WebPictureRenderer;
    try {
      renderer = new WebPictureRenderer(canvas);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'WebGL2 unavailable');
      return;
    }
    let raf = 0;
    let lastSample = 0;
    const start = performance.now();
    const onLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(raf);
      setFailure('The picture lost its GPU context.');
    };
    canvas.addEventListener('webglcontextlost', onLost);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const s = live.current;
      try {
        renderer.render((now - start) / 1000, { scene: s.scene, effects: s.effects, gain: s.gain, dpr }, s.lut, w, h);
        const ready = renderer.pollSample();
        if (ready && s.scene && s.publishSamples) publishFrameSample({ ...ready, context: s.context });
        if (s.scene && s.publishSamples && now - lastSample >= SAMPLE_INTERVAL_MS && hasSampleDemand()) {
          lastSample = now;
          renderer.requestSample();
        }
      } catch (e) {
        cancelAnimationFrame(raf);
        setFailure(e instanceof Error ? e.message : 'Render failed');
      }
    };
    raf = requestAnimationFrame(frame);
    // The continuity reference: the same scene at the same moment, drawn clean (no look, LUT or
    // assist) on a canvas of its own, only when the operator asks for one.
    const unregister = live.current.publishSamples
      ? registerCleanCapture(live.current.context, (maxEdge) => {
          const s = live.current;
          const aspect = canvas.clientWidth > 0 && canvas.clientHeight > 0 ? canvas.clientWidth / canvas.clientHeight : 16 / 9;
          if (!s.scene) return null;
          const size = fitEdge(maxEdge, maxEdge / aspect, maxEdge);
          const still = document.createElement('canvas');
          still.width = size.width;
          still.height = size.height;
          const clean = new WebPictureRenderer(still);
          try {
            const effects = { ...defaultPictureEffects, signal: s.effects.signal ?? s.effects.sourceColor, clipByte: s.effects.clipByte };
            clean.render((performance.now() - start) / 1000, { scene: s.scene, effects, gain: s.gain, dpr: 1 }, null, size.width, size.height);
            return { url: still.toDataURL('image/jpeg', 0.9), width: size.width, height: size.height, aspect };
          } finally {
            clean.dispose();
            (still.getContext('webgl2')?.getExtension('WEBGL_lose_context') as { loseContext(): void } | null)?.loseContext();
          }
        })
      : () => {};
    return () => {
      unregister();
      cancelAnimationFrame(raf);
      canvas.removeEventListener('webglcontextlost', onLost);
      renderer.dispose();
      if (live.current.publishSamples) clearFrameSample(live.current.context);
    };
  }, [live]);

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.width || height !== size.height) setSize({ width, height });
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000', overflow: 'hidden' }} onLayout={onLayout} pointerEvents="none">
      <canvas
        ref={canvasRef}
        data-testid="live-picture-canvas"
        style={{
          position: 'absolute',
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
          display: size.width > 0 && scene ? 'block' : 'none',
        }}
      />
      {failure ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 12, alignItems: 'center' }}>
          <Text style={{ fontFamily: fonts.medium, fontSize: 11, color: 'rgba(255,255,255,0.6)' }}>{failure}</Text>
        </View>
      ) : null}
    </View>
  );
}
