import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTROL_FAMILIES, UPSTREAM_CAPABILITY_CODES, controlCapabilitiesFor, nikonModelId, upstreamCapabilities, vendorOfModel } from './capabilities';

/** Rows of `Fixtures/control-capabilities-*.tsv` (upstream golden vectors). */
function fixtureRows() {
  const rows: Array<{ integration: string; body: string; family: string; state: string }> = [];
  for (const vendor of ['dji', 'luna', 'nikon']) {
    const text = readFileSync(path.join(__dirname, `fixtures/control-capabilities-${vendor}.tsv`), 'utf8');
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('#')) continue;
      const [integration, body, family, state] = line.split('\t');
      rows.push({ integration, body, family, state });
    }
  }
  return rows;
}

describe('control capabilities', () => {
  const rows = fixtureRows();

  it('covers every body in the upstream fixtures, family for family', () => {
    const bodies = new Set(rows.map((r) => `${r.integration}|${r.body}`));
    expect([...bodies].sort()).toEqual(Object.keys(UPSTREAM_CAPABILITY_CODES).sort());
    for (const r of rows) {
      expect(upstreamCapabilities(r.integration, r.body)![r.family as (typeof CONTROL_FAMILIES)[number]], `${r.body} ${r.family}`).toBe(r.state);
    }
  });

  it('lists the families in the fixtures order', () => {
    const first = rows.filter((r) => r.body === rows[0].body).map((r) => r.family);
    expect(first).toEqual([...CONTROL_FAMILIES]);
  });

  it('narrows Nikon to what this app drives and keeps Luna and DJI as upstream', () => {
    const zr = controlCapabilitiesFor('nikon-zr')!;
    expect(zr.iso).toBe('offered');
    expect(zr.iris).toBe('offered');
    expect(zr.gimbal).toBe('unsupported');
    expect(zr.media).toBe('unknown');
    expect(zr.tapFocus).toBe('offered');
    expect(zr.exposureCompensation).toBe('offered');
    expect(controlCapabilitiesFor('insta360-luna-ultra')).toEqual(upstreamCapabilities('luna', 'Luna Ultra'));
    expect(controlCapabilitiesFor('osmo-pocket-3')).toEqual(upstreamCapabilities('dji', 'Osmo Pocket 3'));
    expect(controlCapabilitiesFor('unknown')).toBeNull();
  });

  it('maps vendors and Nikon model strings', () => {
    expect(vendorOfModel('nikon-z')).toBe('nikon');
    expect(vendorOfModel('insta360-luna-ultra')).toBe('insta360');
    expect(vendorOfModel('osmo-nano')).toBe('dji');
    expect(nikonModelId('ZR')).toBe('nikon-zr');
    expect(nikonModelId('Z 6_3')).toBe('nikon-z');
  });
});
