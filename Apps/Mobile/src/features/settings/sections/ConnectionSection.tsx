import { Activity01Icon, Camera01Icon, HardDriveIcon, Link04Icon, SignalFull02Icon, Video01Icon, Wifi01Icon } from '@hugeicons/core-free-icons';
import { useCamera } from '@/camera';
import { modelDisplayName } from '@/camera/defaults';
import { cardReadReadout } from '@/core/media/linkSpeed';
import { connectionPhaseLabel, linkHealthScore, pathLabel } from '@/features/pairing/presentation';
import { useSavedCameras } from '@/state/savedCameras';
import { SettingsRow } from '@/components/settings-ui';
import { LinkHealthScale } from '../components/LinkHealthScale';
import { Group, SwitchRow, ValueRow } from '../components/ui';
import { usePref } from '../components/usePref';

function transportLabel(transport: string, live: boolean): string {
  if (!live) return 'Not connected';
  switch (transport) {
    case 'softap':
      return 'BLE + camera Wi-Fi';
    case 'station':
      return 'BLE + shared Wi-Fi';
    case 'hotspot':
      return 'BLE + phone hotspot';
    case 'watcher':
      return 'Watcher relay';
    case 'demo':
      return 'Demo camera';
    default:
      return 'Connected';
  }
}

/** Link: health, connection facts, saved camera network paths (`MonitorConnectionSettings`). */
export function ConnectionSection() {
  const connection = useCamera((s) => s.connection);
  const identity = useCamera((s) => s.identity);
  const saved = useSavedCameras((s) => s.cameras);
  const [linkStats, setLinkStats] = usePref('showLinkStats');
  const live = connection.phase === 'live';
  const cardRead = cardReadReadout(connection.cardRead);
  const score = linkHealthScore(connection);
  const caption =
    score === null
      ? null
      : `${connection.videoFps} fps · ${(connection.videoKbps / 1000).toFixed(1)} Mbit/s · ${Math.round(connection.lastFrameAgeMs)} ms frame age`;
  const ssid = identity?.ssid && live ? identity.ssid : null;
  const stream = live && connection.streamWidth
    ? `${connection.streamWidth}×${connection.streamHeight} ${connection.streamCodec?.toUpperCase() ?? ''}`.trim()
    : null;

  return (
    <>
      <Group label="Link health">
        <LinkHealthScale caption={caption} score={score} />
      </Group>
      <Group label="Connection">
        <ValueRow icon={Link04Icon} title="Transport" value={transportLabel(connection.transport, live)} />
        <ValueRow
          icon={Activity01Icon}
          title="Phase"
          value={connectionPhaseLabel(connection.phase)}
          last={!live}
        />
        {ssid ? <ValueRow icon={Wifi01Icon} title="Camera Wi-Fi" value={ssid} /> : null}
        {stream ? <ValueRow icon={Video01Icon} title="Live stream" value={stream} /> : null}
        {live ? <ValueRow icon={SignalFull02Icon} title="Signal" value={`${connection.signalBars} of 4`} last={!cardRead} /> : null}
        {live && cardRead ? (
          <ValueRow icon={HardDriveIcon} title="Card read" subtitle={cardRead.peak ? `Peak ${cardRead.peak}` : undefined} value={cardRead.value} last />
        ) : null}
      </Group>
      <Group label="Your cameras">
        {saved.length === 0 ? (
          <ValueRow icon={Camera01Icon} title="Saved" value="None" last />
        ) : (
          saved.map((camera, i) => (
            <SettingsRow
              key={camera.id}
              icon={Camera01Icon}
              title={camera.name}
              subtitle={`${modelDisplayName(camera.model)} · ${pathLabel(camera.path)}`}
              last={i === saved.length - 1}
            />
          ))
        )}
      </Group>
      <Group label="Live readouts">
        <SwitchRow
          icon={Activity01Icon}
          title="Link stats"
          value={linkStats}
          onChange={setLinkStats}
          last
        />
      </Group>
    </>
  );
}
