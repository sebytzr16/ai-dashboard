import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifestUrl = new URL('../../public/manifest.webmanifest', import.meta.url);
const iconUrl = new URL('../../public/icons/icon.svg', import.meta.url);

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

interface WebManifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  display_override: string[];
  orientation: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
}

function readManifest(): WebManifest {
  return JSON.parse(readFileSync(manifestUrl, 'utf8')) as WebManifest;
}

describe('web app manifest', () => {
  it('parses as JSON and installs fullscreen at /overview', () => {
    const manifest = readManifest();
    expect(manifest.name).toBe('AI Dashboard');
    expect(manifest.short_name).toBe('AI Dashboard');
    expect(manifest.start_url).toBe('/overview');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('fullscreen');
    expect(manifest.display_override).toEqual(['fullscreen', 'standalone']);
    expect(manifest.orientation).toBe('any');
  });

  it('uses the dark canvas token for both colours', () => {
    const manifest = readManifest();
    expect(manifest.theme_color.toLowerCase()).toBe('#080e18');
    expect(manifest.background_color.toLowerCase()).toBe('#080e18');
  });

  it('references the SVG brand mark plus 192, 512 and maskable 512 icons', () => {
    const { icons } = readManifest();
    expect(icons.map((icon) => icon.src)).toEqual(expect.arrayContaining([
      '/icons/icon.svg', '/icons/icon-192.png', '/icons/icon-512.png',
    ]));
    expect(icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512')).toBe(true);
    expect(readFileSync(iconUrl, 'utf8')).toContain('<svg');
  });
});
