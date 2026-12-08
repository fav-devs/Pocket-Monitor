import { useEffect, useRef, useState } from 'react';
import { Image, View, type LayoutChangeEvent, type LayoutRectangle } from 'react-native';
import { latestJpegFrame, subscribeJpegFrames, type JpegFrame } from '@/camera/nikon/frames';
import { pictureRect, sameRect, type LivePictureProps } from './LivePicture.shared';

const ASPECT = 16 / 9;

/**
 * Motion-JPEG live view (Nikon): the newest frame from the session as an image, with the body's
 * portrait rotation. Picture effects, LUTs and the scopes' frame samples do not apply to this
 * source yet (docs/camera-integrations.md).
 */
export function JpegPicture({ source, resizeMode = 'fit', onPictureRect }: LivePictureProps) {
  const sessionId = source.kind === 'jpeg' ? source.sessionId : '';
  const [frame, setFrame] = useState<JpegFrame | null>(() => latestJpegFrame(sessionId));
  const [size, setSize] = useState({ width: 0, height: 0 });
  const lastRect = useRef<LayoutRectangle | null>(null);
  const rect = pictureRect(size, ASPECT, resizeMode);

  useEffect(() => {
    setFrame(latestJpegFrame(sessionId));
    let raf = 0;
    let pending: JpegFrame | null = null;
    const unsubscribe = subscribeJpegFrames(sessionId, (f) => {
      pending = f;
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          if (pending) setFrame(pending);
        });
      }
    });
    return () => {
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [sessionId]);

  useEffect(() => {
    if (size.width <= 0 || sameRect(lastRect.current, rect)) return;
    lastRect.current = rect;
    onPictureRect?.(rect);
  });

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width !== size.width || height !== size.height) setSize({ width, height });
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000', overflow: 'hidden' }} onLayout={onLayout} pointerEvents="none">
      {frame ? (
        <Image
          source={{ uri: frame.uri }}
          fadeDuration={0}
          resizeMode={resizeMode === 'fill' ? 'cover' : 'contain'}
          style={{ position: 'absolute', left: rect.x, top: rect.y, width: rect.width, height: rect.height, transform: frame.rotation ? [{ rotate: `${frame.rotation}deg` }] : undefined }}
        />
      ) : null}
    </View>
  );
}
