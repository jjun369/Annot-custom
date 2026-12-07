import { NextResponse } from 'next/server';
import { APP_VERSION } from '@/lib/app-info';

const RELEASE_API = 'https://api.github.com/repos/jjun369/PageDock-Releases/releases/latest';

export async function GET() {
  try {
    const response = await fetch(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(5_000),
      next: { revalidate: 600 },
    });
    if (!response.ok) throw new Error('Release lookup failed');
    const release = await response.json() as { tag_name?: unknown; assets?: Array<{ name: string }> };
    const tag = typeof release.tag_name === 'string' && /^v\d+\.\d+\.\d+$/.test(release.tag_name) ? release.tag_name : null;
    const version = tag?.slice(1);
    const asset = `PageDock-Setup-${version}.exe`;
    if (!tag || !version || !release.assets?.some(({ name }) => name === asset)) throw new Error('Installer unavailable');
    const current = APP_VERSION.split('.').map(Number);
    const available = version.split('.').map(Number);
    const changed = available.findIndex((value, index) => value !== current[index]);
    const update = changed >= 0 && available[changed] > current[changed] ? {
      version,
      url: `https://github.com/jjun369/PageDock-Releases/releases/tag/${tag}`,
    } : null;
    return NextResponse.json({ update });
  } catch {
    return NextResponse.json({ error: '최신 버전을 확인할 수 없습니다. GitHub에서 확인해 주세요.' }, { status: 502 });
  }
}
