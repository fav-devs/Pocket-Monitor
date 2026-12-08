import { describe, expect, it } from 'vitest';
import { resolveModel } from '../status/cameraModel';
import {
  cameraConfigureFrame,
  cameraFrameRate,
  cameraStreamCapability,
  CameraLivestreamError,
  endCameraLivestream,
  redactedAddress,
  startCameraLivestream,
  type CameraLivestreamLink,
} from './cameraPublish';
import { cameraQualityLine, destinationProblem, endNotice, formatBitrate, formatElapsed, qualityLine, spokenBitrate, spokenElapsed } from './copy';
import { describeDestination, destinationFor, parseDestination, publishURL, redactKey, serverProblem } from './destination';
import { effectiveQuality, offeredQualities, resolveOutput, streamEligibility } from './output';
import { CUSTOM_STREAM_PRESET, STREAM_SERVICES, streamService } from './presets';
import type { DumlFrame } from '../duml/frame';

const ok = (r: ReturnType<typeof parseDestination>) => {
  if (!r.ok) throw new Error(r.error);
  return r.destination;
};
const err = (r: ReturnType<typeof parseDestination>) => (r.ok ? null : r.error);

// Vectors from OpenCine Tests/OpenCineStreamingTests/StreamDestinationTests.swift.
describe('stream destination', () => {
  it('parses a service path', () => {
    const d = ok(parseDestination('rtmps://live.example.com:443/rtmp/', 'abc'));
    expect(d).toMatchObject({ host: 'live.example.com', port: 443, app: 'rtmp', tcUrl: 'rtmps://live.example.com:443/rtmp', encrypted: true });
  });

  it('keeps several app segments and defaults to 443', () => {
    const d = ok(parseDestination('rtmps://a.example.com/stage/live', 'k'));
    expect(d.app).toBe('stage/live');
    expect(d.tcUrl).toBe('rtmps://a.example.com:443/stage/live');
    expect(d.port).toBe(443);
  });

  it('refuses plain rtmp unless allowed, and other schemes always', () => {
    expect(err(parseDestination('rtmp://a.example.com/live2', 'k'))).toBe('notRTMPS');
    expect(err(parseDestination('http://a.example.com/live2', 'k', true))).toBe('notRTMPS');
    const plain = ok(parseDestination('rtmp://a.example.com/live2', 'k', true));
    expect(plain).toMatchObject({ encrypted: false, port: 1935, tcUrl: 'rtmp://a.example.com:1935/live2' });
    expect(ok(parseDestination('rtmps://a.example.com/live2', 'k', true)).encrypted).toBe(true);
    expect(ok(parseDestination('RTMP://a.example.com:8080/live', 'k', true)).port).toBe(8080);
  });

  it.each(['rtmps://', 'rtmps:///app', 'not a url', 'rtmps://host:99999/app', 'rtmps://host'])('refuses malformed %s', (url) => {
    expect(err(parseDestination(url, 'k'))).toBe('invalidServerURL');
  });

  it('trims pasted whitespace and checks the key', () => {
    const d = ok(parseDestination(' rtmps://a.example.com/app\n', '  key-1?s=2&t=3 \n'));
    expect(d.streamKey).toBe('key-1?s=2&t=3');
    expect(d.app).toBe('app');
    expect(err(parseDestination('rtmps://a.example.com/app', '  \n'))).toBe('emptyKey');
    expect(err(parseDestination('rtmps://a.example.com/app', 'rtmps://x/y'))).toBe('keyLooksLikeURL');
  });

  it('keeps the key out of its description and redacts it from server text', () => {
    const d = ok(parseDestination('rtmps://a.example.com/app', 'SECRETKEY'));
    expect(describeDestination(d)).not.toContain('SECRETKEY');
    expect(d.tcUrl).not.toContain('SECRETKEY');
    expect(redactKey('NetStream.Publish.BadName: secretkey is in use', 'SECRETKEY')).toBe('NetStream.Publish.BadName: [key] is in use');
    expect(redactKey('bad a%2Fb', 'a/b')).toBe('bad [key]');
  });

  it('picks the preset server and its scheme rule', () => {
    const youtube = streamService('youtube');
    const fixed = destinationFor(youtube, 'rtmp://ignored.example.com/x', 'k');
    expect(fixed.ok && fixed.destination.host).toBe('a.rtmps.youtube.com');
    expect(err(destinationFor(streamService('instagram'), 'rtmp://edge.example.com/rtmp', 'k'))).toBe('notRTMPS');
    expect(err(destinationFor(CUSTOM_STREAM_PRESET, null, 'k'))).toBe('invalidServerURL');
    const custom = destinationFor(CUSTOM_STREAM_PRESET, 'rtmp://edge.example.com/live', 'k');
    expect(custom.ok && custom.destination.encrypted).toBe(false);
    expect(serverProblem(CUSTOM_STREAM_PRESET, 'rtmp://edge.example.com/live')).toBeNull();
    expect(serverProblem(CUSTOM_STREAM_PRESET, 'edge')).toBe('invalidServerURL');
  });

  it('builds the camera publish address from the entered server', () => {
    const d = ok(parseDestination('rtmps://a.rtmps.youtube.com/live2/', 'abcd-efgh'));
    expect(publishURL(d)).toBe('rtmps://a.rtmps.youtube.com/live2/abcd-efgh');
  });

  it('lists the services, then Custom server', () => {
    expect(STREAM_SERVICES.map((s) => s.id)).toEqual(['twitch', 'youtube', 'facebook', 'instagram', 'custom']);
    expect(STREAM_SERVICES.filter((s) => s.allowsPlainRTMP).map((s) => s.id)).toEqual(['custom']);
    for (const s of STREAM_SERVICES) if (s.serverURL) expect(s.serverURL.startsWith('rtmps://')).toBe(true);
  });
});

// Vectors from OpenCine StreamOutputFormatTests.swift.
describe('stream output', () => {
  const p720 = { width: 1280, height: 720, frameRate: 25 };
  const custom = CUSTOM_STREAM_PRESET;
  const capped = (cap: number | null, aspect: 'landscape16x9' | 'portrait9x16' = 'landscape16x9') => ({ ...custom, maxVideoBitrateBps: cap, aspect });

  it('follows the source and never pretends to more', () => {
    expect(resolveOutput(p720, custom)).toEqual({
      width: 1280,
      height: 720,
      frameRate: 25,
      videoBitrateBps: 3_000_000,
      keyframeIntervalSeconds: 2,
      audioBitrateBps: 160_000,
      audioSampleRate: 48_000,
      audioChannels: 2,
    });
    expect(resolveOutput({ width: 1920, height: 1080, frameRate: 30 }, custom)).toMatchObject({ width: 1920, height: 1080, videoBitrateBps: 6_000_000 });
    expect(resolveOutput({ width: 3840, height: 2160, frameRate: 24 }, custom)).toMatchObject({ width: 1920, height: 1080, frameRate: 24 });
    expect(resolveOutput({ width: 720, height: 1280, frameRate: null }, custom)).toMatchObject({ width: 1280, height: 720, frameRate: 30 });
    expect(resolveOutput({ width: 960, height: 720, frameRate: null }, custom)).toMatchObject({ width: 1280, height: 720 });
    expect(resolveOutput({ width: 640, height: 480, frameRate: null }, custom)).toMatchObject({ width: 854, height: 480, videoBitrateBps: 2_000_000 });
  });

  it('caps the bitrate and turns vertical presets upright', () => {
    expect(resolveOutput(p720, capped(2_000_000)).videoBitrateBps).toBe(2_000_000);
    expect(resolveOutput(p720, capped(9_000_000)).videoBitrateBps).toBe(3_000_000);
    expect(resolveOutput(p720, capped(null, 'portrait9x16'))).toMatchObject({ width: 720, height: 1280 });
  });

  it('offers 1080p upscaled only below 1080 lines', () => {
    expect(offeredQualities(p720)).toEqual(['cameraFeed', 'upscaled1080p']);
    expect(offeredQualities({ width: 1920, height: 1080, frameRate: 30 })).toEqual(['cameraFeed']);
    expect(offeredQualities(null)).toEqual(['cameraFeed']);
    expect(effectiveQuality('upscaled1080p', { width: 1920, height: 1080, frameRate: 30 })).toBe('cameraFeed');
    expect(resolveOutput(p720, custom, 'upscaled1080p')).toMatchObject({ width: 1920, height: 1080, videoBitrateBps: 6_000_000 });
  });

  it('streams only where the camera and the phone keep the internet', () => {
    expect(streamEligibility('station', true)).toBe('allowed');
    expect(streamEligibility('hotspot', true)).toBe('allowed');
    expect(streamEligibility('demo', true)).toBe('allowed');
    expect(streamEligibility('softap', true)).toBe('cameraWiFi');
    expect(streamEligibility('watcher', true)).toBe('noCamera');
    expect(streamEligibility('station', false)).toBe('noCamera');
  });
});

describe('stream copy', () => {
  it('formats elapsed time and bitrate as the readout shows them', () => {
    expect(formatElapsed(754)).toBe('12:34');
    expect(formatElapsed(3723)).toBe('1:02:03');
    expect(spokenElapsed(754)).toBe('12 minutes 34 seconds');
    expect(spokenElapsed(3723)).toBe('1 hour 2 minutes 3 seconds');
    expect(spokenElapsed(61)).toBe('1 minute 1 second');
    expect(formatBitrate(3_100_000)).toBe('3.1 Mbps');
    expect(formatBitrate(6_000_000)).toBe('6 Mbps');
    expect(formatBitrate(850_000)).toBe('850 kbps');
    expect(spokenBitrate(3_100_000)).toBe('3.1 megabits per second');
  });

  it('names the quality, upscaled and vertical included', () => {
    const custom = CUSTOM_STREAM_PRESET;
    expect(qualityLine(resolveOutput({ width: 1280, height: 720, frameRate: 30 }, custom))).toBe('720p, 30 fps, 3 Mbps');
    expect(qualityLine(resolveOutput({ width: 1280, height: 720, frameRate: 30 }, custom, 'upscaled1080p'), 'upscaled1080p')).toBe('1080p upscaled, 30 fps, 6 Mbps');
    expect(qualityLine(resolveOutput({ width: 1280, height: 720, frameRate: 29.97 }, streamService('instagram')))).toBe('720p vertical, 29.97 fps, 3 Mbps');
    expect(cameraQualityLine(30, 6000)).toBe('1080p from camera, 30 fps, 6 Mbps');
  });

  it('has a notice for every end but the operator stop', () => {
    expect(endNotice({ kind: 'stopped' })).toBeNull();
    expect(endNotice({ kind: 'refused', reason: 'NetStream.Publish.BadName' })).toContain('BadName');
    expect(endNotice({ kind: 'background' })).toBe('The stream ended when the app left the screen.');
    expect(destinationProblem('notRTMPS', CUSTOM_STREAM_PRESET)).toBe('Use an rtmps:// or rtmp:// address.');
    expect(destinationProblem('notRTMPS', streamService('twitch'))).toBe('Use the rtmps:// address the service gave you.');
  });
});

// The camera's own livestream. Bytes from OpenCine Fixtures/dji-livestream-frames.tsv; order from
// DJICameraStreamPublisherTests (e665a004).
describe('camera livestream', () => {
  const pocket3 = resolveModel(null, 'Osmo Pocket 3');
  const pocket4pro = resolveModel(null, 'Osmo Pocket 4 Pro');
  const pocket4 = resolveModel(null, 'Osmo Pocket 4');
  const nano = resolveModel(null, 'Osmo Nano');
  const url = 'rtmp://172.20.10.1:1935/live/abcd';
  const hexOf = (u: ArrayLike<number>) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');

  it('declares which bodies publish their own 1080p', () => {
    expect(cameraStreamCapability(pocket4pro)).toMatchObject({ codecs: ['hevc', 'h264'], experimental: false, configureVersion: 1, takesLUT: false });
    expect(cameraStreamCapability(pocket4)).toMatchObject({ experimental: true, configureVersion: 1 });
    expect(cameraStreamCapability(pocket3)).toMatchObject({ codecs: ['h264'], experimental: true, configureVersion: 0 });
    expect(cameraStreamCapability(nano)).toBeNull();
    const cap = cameraStreamCapability(pocket4pro)!;
    expect(cameraFrameRate(cap, 25)).toBe(25);
    expect(cameraFrameRate(cap, 60)).toBe(30);
  });

  it('configures the address byte-exact', () => {
    const v1 = cameraConfigureFrame(cameraStreamCapability(pocket4pro)!, { url, frameRate: 30, bitrateKbps: 6000, codec: 'hevc' }, 1);
    expect(hexOf(v1.payload)).toBe(
      '01a5000a70170201030000009a007b2272746d7041646472657373223a2272746d703a5c2f5c2f3137322e32302e31302e313a313933355c2f6c6976655c2f61626364222c22636f646563223a2248455643222c22456e68616e63656452544d50223a747275652c22737570706f727453746f704c697665223a66616c73652c2277617465726d61726b223a302c226f7269656e746174696f6e223a226c616e647363617065227d',
    );
    const avc = cameraConfigureFrame(cameraStreamCapability(pocket4pro)!, { url, frameRate: 30, bitrateKbps: 6000, codec: 'h264' }, 1);
    expect(hexOf(avc.payload)).toContain(hexOf(new TextEncoder().encode('"codec":"AVC"')));
    const v0 = cameraConfigureFrame(cameraStreamCapability(pocket3)!, { url, frameRate: 25, bitrateKbps: 6000, codec: 'hevc' }, 1);
    expect(hexOf(v0.payload)).toBe('002c000a7017020102000000210072746d703a2f2f3137322e32302e31302e313a313933352f6c6976652f61626364');
    expect(() => cameraConfigureFrame(cameraStreamCapability(pocket3)!, { url: `rtmp://h/${'x'.repeat(300)}`, frameRate: 25, bitrateKbps: 6000, codec: 'h264' }, 1)).toThrow(
      CameraLivestreamError,
    );
  });

  function scripted(replies: Record<string, Array<number[] | null>> = {}) {
    const sent: DumlFrame[] = [];
    const pauses: number[] = [];
    const lines: string[] = [];
    let seq = 100;
    const link: CameraLivestreamLink = {
      next: () => ++seq,
      async exchange(frame) {
        sent.push(frame);
        const key = `${frame.cmdSet.toString(16).padStart(2, '0')}/${frame.cmdId.toString(16).padStart(2, '0')}`;
        const queue = replies[key] ?? [];
        const reply = queue.length ? queue.shift()! : key === '07/47' ? [0, 0] : [0];
        if (reply === null) throw new Error('timeout');
        return { ...frame, sender: 8, receiver: 2, flags: 0x80, payload: Uint8Array.from(reply) };
      },
      sleep: async (s) => void pauses.push(s),
      log: (line) => void lines.push(line),
    };
    const names = () => sent.map((f) => `${f.cmdSet.toString(16).padStart(2, '0')}/${f.cmdId.toString(16).padStart(2, '0')}`);
    return { link, sent, pauses, lines, names };
  }

  const network = { ssid: 'Studio', password: 'hunter2-wifi' };
  const request = { url: 'rtmps://a.rtmps.youtube.com/live2/SECRETKEY99', frameRate: 30, bitrateKbps: 6000, codec: 'hevc' as const };

  it('runs end, mode, settle, join, configure, start and logs no secret', async () => {
    const s = scripted();
    await startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, s.link);
    expect(s.names()).toEqual(['02/8e', '02/e1', '07/47', '08/78', '02/8e']);
    expect(Array.from(s.sent[4].payload)).toEqual([1, 1, 0x1a, 0, 1, 1]);
    expect(s.pauses).toEqual([1]);
    const log = s.lines.join('\n');
    expect(log).not.toContain('hunter2');
    expect(log).not.toContain('SECRETKEY99');
    expect(log).toContain('SECR****');
    expect(redactedAddress(request.url)).toBe('rtmps://a.rtmps.youtube.com/live2/SECR****');
  });

  it('retries the join on 01 ff and refuses a rejected join', async () => {
    const retry = scripted({ '07/47': [[1, 0xff], [0, 0]] });
    await startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, retry.link);
    expect(retry.names().filter((n) => n === '07/47')).toHaveLength(2);
    expect(retry.pauses).toEqual([1, 5]);
    const refused = scripted({ '07/47': [[1, 2]] });
    await expect(startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, refused.link)).rejects.toMatchObject({ failure: 'joinRefused' });
  });

  it('stops at a silent or refused step', async () => {
    const silent = scripted({ '02/e1': [null] });
    await expect(startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, silent.link)).rejects.toMatchObject({ failure: 'noReply' });
    const refused = scripted({ '02/8e': [[0], [0xd6]] });
    await expect(startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, refused.link)).rejects.toMatchObject({
      failure: 'startRefused',
      reply: [0xd6],
    });
    const cleanupSilent = scripted({ '02/8e': [null] });
    await startCameraLivestream(cameraStreamCapability(pocket4pro)!, request, network, cleanupSilent.link);
  });

  it('ends with 02/8E 01 01 1A 00 01 02', async () => {
    const s = scripted();
    expect(await endCameraLivestream(s.link)).toBe(true);
    expect(Array.from(s.sent[0].payload)).toEqual([1, 1, 0x1a, 0, 1, 2]);
    expect(await endCameraLivestream(scripted({ '02/8e': [null] }).link)).toBe(false);
  });
});
